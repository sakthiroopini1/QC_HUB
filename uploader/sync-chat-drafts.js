'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const {
  createServiceClient,
  parseCliArgs,
  resolveUserIdByEmail,
  sanitizeLog,
} = require('./config');
const { getValidAccessToken, loadGchatEnv } = require('./gchat-auth');
const { buildChatMessageUrl, classifyChatMessage } = require('./classify-chat-task');

const CHAT_API_BASE = 'https://chat.googleapis.com/v1';
const OVERLAP_BUFFER_MS = 5 * 60 * 1000;
const MAX_MESSAGES_PER_SPACE = 500;
const MONDAY_LOOKBACK_HOURS = 36;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function isMondayInIst(nowMs = Date.now()) {
  const istDay = new Date(nowMs + IST_OFFSET_MS).getUTCDay();
  return istDay === 1;
}

function printHelp() {
  console.log(`
Usage: npm run chat:sync -- [options]

Scans your work Google Workspace Chat Spaces for direct @mentions that look like
assigned tasks and stages them into public.task_drafts (deduplicated permanently).

Options:
  --dry-run             Preview detected drafts without writing to Supabase
  --since-hours=<n>     Override watermark lookback window in hours for this run
  --space=<spaceId>     Only scan a single Space (e.g. spaces/AAAA1234)
  --json                Output machine-readable JSON summary
  --help                Show this help message
`);
}

function loadSupabaseEnv() {
  const candidates = [
    path.resolve(__dirname, '..', '.env'),
    path.resolve(__dirname, '..', '.env.local'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
}

function parseAllowedSpaces() {
  return String(process.env.GCHAT_ALLOWED_SPACES || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function parseProjectHints() {
  const raw = (process.env.GCHAT_PROJECT_HINTS || '').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function chatApiGet(endpointPath, accessToken) {
  const url = `${CHAT_API_BASE}${endpointPath}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = payload?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Google Chat API request failed (${res.status}): ${msg}`);
  }
  return payload;
}

async function listAllSpaces(accessToken) {
  const spaces = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams({
      pageSize: '100',
      filter: 'spaceType = "SPACE"',
    });
    if (pageToken) qs.set('pageToken', pageToken);

    const data = await chatApiGet(`/spaces?${qs.toString()}`, accessToken);
    if (Array.isArray(data.spaces)) {
      for (const s of data.spaces) {
        // Double-check strictly SPACE only (skip DIRECT_MESSAGE / GROUP_CHAT)
        if (s?.spaceType === 'SPACE' || (!s?.spaceType && s?.type === 'ROOM')) {
          spaces.push(s);
        }
      }
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return spaces;
}

async function listSpaceMessagesSince(spaceName, sinceIso, accessToken) {
  const messages = [];
  let pageToken = '';

  do {
    const qs = new URLSearchParams({
      pageSize: '100',
      filter: `createTime > "${sinceIso}"`,
      orderBy: 'createTime asc',
    });
    if (pageToken) qs.set('pageToken', pageToken);

    const data = await chatApiGet(`/${spaceName}/messages?${qs.toString()}`, accessToken);
    if (Array.isArray(data.messages)) {
      messages.push(...data.messages);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken && messages.length < MAX_MESSAGES_PER_SPACE);

  return messages;
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  loadSupabaseEnv();
  loadGchatEnv();

  const dryRun = Boolean(cliArgs['dry-run']);
  const outputJson = Boolean(cliArgs.json);
  const onlySpace = cliArgs.space ? String(cliArgs.space).trim() : '';
  const sinceHoursOverride =
    cliArgs['since-hours'] !== undefined
      ? Math.max(1, Number.parseFloat(cliArgs['since-hours']) || 24)
      : null;
  const defaultLookbackHours = Math.max(
    1,
    Number.parseFloat(process.env.GCHAT_INITIAL_LOOKBACK_HOURS || '48') || 48
  );

  const { accessToken, selfUserName, userEmail } = await getValidAccessToken();
  if (!selfUserName) {
    throw new Error(
      'Could not resolve your Google Chat user ID. Set GCHAT_SELF_USER_NAME=users/<id> in qc-hub/.env.gchat or re-run npm run chat:auth.'
    );
  }

  const supabase = createServiceClient();
  const ownerUserId = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
  if (!ownerUserId) {
    throw new Error(
      `QC_USER_EMAIL (${process.env.QC_USER_EMAIL || 'unset'}) did not match a row in public.user_profiles.`
    );
  }

  const [{ data: projectRows }, { data: syncStateRows }] = await Promise.all([
    supabase.from('projects').select('id, slug, name'),
    supabase
      .from('chat_sync_state')
      .select('source_space_id, last_synced_at')
      .eq('owner_user_id', ownerUserId),
  ]);

  const projectSlugToId = new Map();
  const projectSlugToName = new Map();
  for (const p of projectRows || []) {
    projectSlugToId.set(p.slug.toLowerCase(), p.id);
    projectSlugToName.set(p.slug.toLowerCase(), p.name);
  }

  const watermarkBySpace = new Map();
  for (const row of syncStateRows || []) {
    watermarkBySpace.set(row.source_space_id, row.last_synced_at);
  }

  const allowedSpaces = parseAllowedSpaces();
  const projectHints = parseProjectHints();
  const nowMs = Date.now();
  const syncStartedAt = new Date(nowMs).toISOString();
  const mondayLookbackActive = sinceHoursOverride === null && isMondayInIst(nowMs);
  const mondayFloorMs = nowMs - MONDAY_LOOKBACK_HOURS * 3600 * 1000;

  if (!outputJson) {
    if (mondayLookbackActive) {
      console.log(`Monday lookback active: scanning last ${MONDAY_LOOKBACK_HOURS} hours`);
    }
    console.log('Listing Google Chat Spaces...');
  }
  const allSpaces = await listAllSpaces(accessToken);
  const targetSpaces = allSpaces.filter((space) => {
    const id = String(space.name || '').toLowerCase();
    const display = String(space.displayName || '').toLowerCase();
    if (onlySpace) return id === onlySpace.toLowerCase() || display === onlySpace.toLowerCase();
    if (allowedSpaces.length === 0) return false;
    return allowedSpaces.some((a) => a === id || a === display);
  });

  if (!outputJson) {
    if (!onlySpace && allowedSpaces.length === 0) {
      console.log(
        'No Spaces listed in GCHAT_ALLOWED_SPACES (in qc-hub/.env.gchat). Skipping all Spaces.'
      );
    } else {
      console.log(
        `Found ${targetSpaces.length} Space(s) to scan (skipping ${allSpaces.length - targetSpaces.length} not in allowlist).`
      );
    }
  }

  const candidateRows = [];
  const scannedSpaces = [];
  let totalMessagesScanned = 0;

  for (let i = 0; i < targetSpaces.length; i += 1) {
    const space = targetSpaces[i];
    const spaceId = space.name;
    const spaceName = space.displayName || spaceId;

    let sinceMs;
    if (sinceHoursOverride !== null) {
      sinceMs = nowMs - sinceHoursOverride * 3600 * 1000;
    } else if (watermarkBySpace.has(spaceId)) {
      const wm = Date.parse(watermarkBySpace.get(spaceId));
      sinceMs = Number.isFinite(wm)
        ? wm - OVERLAP_BUFFER_MS
        : nowMs - defaultLookbackHours * 3600 * 1000;
    } else {
      sinceMs = nowMs - defaultLookbackHours * 3600 * 1000;
    }

    if (mondayLookbackActive && sinceMs > mondayFloorMs) {
      sinceMs = mondayFloorMs;
    }

    if (!outputJson) {
      process.stdout.write(`Scanning space ${i + 1}/${targetSpaces.length}: ${spaceName}... `);
    }

    const sinceIso = new Date(sinceMs).toISOString();
    const messages = await listSpaceMessagesSince(spaceId, sinceIso, accessToken);
    totalMessagesScanned += messages.length;
    scannedSpaces.push({ spaceId, spaceName, messagesScanned: messages.length });

    let spaceMatches = 0;
    for (const msg of messages) {
      const verdict = classifyChatMessage(msg, {
        selfUserName,
        spaceName,
        projectHints,
      });
      if (!verdict.isTask) continue;
      spaceMatches += 1;

      const projectId = verdict.projectSlugHint
        ? projectSlugToId.get(verdict.projectSlugHint.toLowerCase()) || null
        : null;

      candidateRows.push({
        owner_user_id: ownerUserId,
        project_id: projectId,
        source: 'google_chat',
        source_space_id: spaceId,
        source_space_name: spaceName,
        source_message_id: msg.name,
        source_thread_id: msg.thread?.name || '',
        source_url: buildChatMessageUrl(spaceId, msg.thread?.name || ''),
        sender_name: msg.sender?.displayName || 'Workspace Member',
        sender_email: '',
        raw_message: String(msg.text || msg.formattedText || '').trim(),
        suggested_title: verdict.suggestedTitle,
        classification_reason: verdict.reason,
        source_sent_at: msg.createTime || syncStartedAt,
        status: 'draft',
        _projectHintName: verdict.projectSlugHint
          ? projectSlugToName.get(verdict.projectSlugHint.toLowerCase()) || verdict.projectSlugHint
          : null,
      });
    }

    if (!outputJson) {
      console.log(`${messages.length} msg(s), ${spaceMatches} task(s)`);
    }
  }

  let insertedCount = 0;
  let deduplicatedCount = 0;

  if (!dryRun && candidateRows.length > 0) {
    const dbRows = candidateRows.map(({ _projectHintName, ...row }) => row);
    const { data: inserted, error: insertErr } = await supabase
      .from('task_drafts')
      .upsert(dbRows, {
        onConflict: 'owner_user_id,source_message_id',
        ignoreDuplicates: true,
      })
      .select('id, source_message_id');

    if (insertErr) {
      throw new Error(`Failed to stage task_drafts: ${insertErr.message}`);
    }
    insertedCount = (inserted || []).length;
    deduplicatedCount = dbRows.length - insertedCount;
  }

  if (!dryRun && scannedSpaces.length > 0) {
    const statePayload = scannedSpaces.map((s) => ({
      owner_user_id: ownerUserId,
      source_space_id: s.spaceId,
      source_space_name: s.spaceName,
      last_synced_at: syncStartedAt,
    }));

    const { error: stateErr } = await supabase
      .from('chat_sync_state')
      .upsert(statePayload, { onConflict: 'owner_user_id,source_space_id' });

    if (stateErr) {
      throw new Error(`Drafts synced, but failed to update chat_sync_state: ${stateErr.message}`);
    }
  }

  const summary = {
    dryRun,
    workAccount: userEmail || selfUserName,
    spacesScanned: scannedSpaces.length,
    messagesScanned: totalMessagesScanned,
    candidatesMatched: candidateRows.length,
    newDraftsStaged: dryRun ? 0 : insertedCount,
    alreadySeenSkipped: dryRun ? 0 : deduplicatedCount,
    candidates: candidateRows.map((c) => ({
      space: c.source_space_name,
      sender: c.sender_name,
      sentAt: c.source_sent_at,
      project: c._projectHintName,
      suggestedTitle: c.suggested_title,
      reason: c.classification_reason,
      sourceMessageId: c.source_message_id,
    })),
  };

  if (outputJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`\n=== Google Workspace Chat Sync${dryRun ? ' [DRY RUN]' : ''} ===`);
  console.log(`Account:            ${summary.workAccount}`);
  console.log(`Spaces scanned:     ${summary.spacesScanned}`);
  console.log(`Messages checked:   ${summary.messagesScanned}`);
  console.log(`Tasks detected:     ${summary.candidatesMatched}`);
  if (!dryRun) {
    console.log(`New drafts staged:  ${summary.newDraftsStaged}`);
    console.log(`Already seen/skip:  ${summary.alreadySeenSkipped}`);
  }

  if (summary.candidates.length > 0) {
    console.log('\nDetected Task Candidates:');
    summary.candidates.forEach((c, idx) => {
      const projTag = c.project ? ` [${c.project}]` : '';
      console.log(`  ${idx + 1}. (${c.space})${projTag} ${c.suggestedTitle}`);
      console.log(`     From: ${c.sender} · ${c.reason}`);
    });
  }
  console.log('');
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
