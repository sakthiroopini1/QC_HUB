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

const VALID_PRIORITIES = new Set(['Critical', 'High', 'Medium', 'Low']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function getTodayIstDate() {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

function printHelp() {
  console.log(`
Usage: npm run chat:drafts -- [options]

Review pending Google Chat task drafts and active QC tasks from CLI / bookend chat.

Options:
  --list                     List pending drafts and open QC tasks (default)
  --add=<id|#>               Promote pending draft (UUID or 1-based #) to Active QC Tasks
  --title="<text>"           Optional edited title when using --add
  --project=<slug>           Optional project slug override when using --add
  --priority=<level>         Critical | High | Medium | Low (default: Medium)
  --notes="<text>"           Optional notes when using --add
  --discard=<id|#>           Discard pending draft (permanent dedup tombstone)
  --done=<id|#>              Mark active QC task Done and log to today's Daily Work Log
  --date=<YYYY-MM-DD>        Optional Daily Work Log date override for --done
  --json                     Output raw JSON for --list
  --help                     Show this help message
`);
}

async function resolveOwner(supabase) {
  const ownerId = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
  if (!ownerId) {
    throw new Error(
      `QC_USER_EMAIL (${process.env.QC_USER_EMAIL || 'unset'}) did not match a row in public.user_profiles.`
    );
  }
  return ownerId;
}

async function fetchPendingDrafts(supabase, ownerId) {
  const { data, error } = await supabase
    .from('task_drafts')
    .select(
      'id, project_id, source_space_name, source_url, sender_name, raw_message, suggested_title, classification_reason, source_sent_at, status'
    )
    .eq('owner_user_id', ownerId)
    .eq('status', 'draft')
    .order('source_sent_at', { ascending: false })
    .limit(50);

  if (error) throw new Error(`Failed to fetch task_drafts: ${error.message}`);
  return data || [];
}

async function fetchOpenTasks(supabase, ownerId) {
  const { data, error } = await supabase
    .from('qc_tasks')
    .select(
      'id, project_id, title, notes, source_space_name, sender_name, priority, status, logged_to_daily_log_id, logged_to_daily_log_date, created_at'
    )
    .eq('owner_user_id', ownerId)
    .in('status', ['To Do', 'In Progress'])
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) throw new Error(`Failed to fetch qc_tasks: ${error.message}`);
  return data || [];
}

function resolveByIdOrIndex(rows, rawSelector, entityLabel) {
  const sel = String(rawSelector || '').trim().replace(/^#/, '');
  if (UUID_RE.test(sel)) {
    const match = rows.find((r) => r.id.toLowerCase() === sel.toLowerCase());
    if (!match) throw new Error(`${entityLabel} ${sel} was not found in your pending list.`);
    return match;
  }
  const idx = Number.parseInt(sel, 10);
  if (!Number.isInteger(idx) || idx < 1 || idx > rows.length) {
    throw new Error(`Invalid ${entityLabel} selector "${rawSelector}". Run --list to see valid numbers.`);
  }
  return rows[idx - 1];
}

async function handleAddDraft(supabase, ownerId, cliArgs) {
  const drafts = await fetchPendingDrafts(supabase, ownerId);
  const draft = resolveByIdOrIndex(drafts, cliArgs.add, 'Draft');

  const title = (cliArgs.title ? String(cliArgs.title).trim() : '') || draft.suggested_title;
  const priority = VALID_PRIORITIES.has(cliArgs.priority) ? cliArgs.priority : 'Medium';
  let projectId = draft.project_id || null;

  if (cliArgs.project) {
    const { data: proj } = await supabase
      .from('projects')
      .select('id')
      .eq('slug', String(cliArgs.project).trim())
      .maybeSingle();
    if (!proj) throw new Error(`Project slug "${cliArgs.project}" was not found.`);
    projectId = proj.id;
  }

  const notes = cliArgs.notes ? String(cliArgs.notes).trim() : '';
  const { data: rpcTask, error: rpcErr } = await supabase.rpc('promote_task_draft', {
    p_draft_id: draft.id,
    p_title: title,
    p_project_id: projectId,
    p_priority: priority,
    p_notes: notes,
  });

  if (!rpcErr && rpcTask) {
    console.log(`Added to Active QC Tasks: "${rpcTask.title}" [${rpcTask.priority}] (${rpcTask.id})`);
    return;
  }

  // Fallback only when service_role client lacks auth.uid() for the authenticated RPC
  if (rpcErr && !(rpcErr.code === '42501' && /Please sign in again/i.test(rpcErr.message || ''))) {
    throw new Error(`Failed to promote draft via RPC: ${rpcErr.message}`);
  }

  const { data: task, error: insErr } = await supabase
    .from('qc_tasks')
    .insert({
      owner_user_id: ownerId,
      project_id: projectId,
      source_draft_id: draft.id,
      title,
      notes,
      source_space_name: draft.source_space_name || '',
      source_url: draft.source_url || '',
      sender_name: draft.sender_name || '',
      priority,
      status: 'To Do',
    })
    .select('id, title, priority, status')
    .single();

  if (insErr) throw new Error(`Failed to promote draft to qc_tasks: ${insErr.message}`);

  const { error: updErr } = await supabase
    .from('task_drafts')
    .update({
      status: 'added',
      promoted_task_id: task.id,
      suggested_title: title,
      project_id: projectId,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', draft.id)
    .eq('owner_user_id', ownerId);

  if (updErr) throw new Error(`Task created (${task.id}), but failed to update draft status: ${updErr.message}`);

  console.log(`Added to Active QC Tasks: "${task.title}" [${task.priority}] (${task.id})`);
}

async function handleDiscardDraft(supabase, ownerId, selector) {
  const drafts = await fetchPendingDrafts(supabase, ownerId);
  const draft = resolveByIdOrIndex(drafts, selector, 'Draft');

  const { error } = await supabase
    .from('task_drafts')
    .update({
      status: 'discarded',
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', draft.id)
    .eq('owner_user_id', ownerId);

  if (error) throw new Error(`Failed to discard draft: ${error.message}`);
  console.log(`Discarded draft "${draft.suggested_title}" (will not reappear on future syncs).`);
}

async function handleDoneTask(supabase, ownerId, cliArgs) {
  const openTasks = await fetchOpenTasks(supabase, ownerId);
  const task = resolveByIdOrIndex(openTasks, cliArgs.done, 'Task');
  const logDate = cliArgs.date || getTodayIstDate();

  const { data: rpcTask, error: rpcErr } = await supabase.rpc('complete_qc_task', {
    p_task_id: task.id,
    p_log_date: logDate,
  });

  if (!rpcErr && rpcTask) {
    console.log(
      `Marked "${rpcTask.title}" as Done and logged it to Daily Log (${rpcTask.logged_to_daily_log_date || logDate}).`
    );
    return;
  }

  // Fallback only when service_role client lacks auth.uid() for the authenticated RPC
  if (rpcErr && !(rpcErr.code === '42501' && /Please sign in again/i.test(rpcErr.message || ''))) {
    throw new Error(`Failed to complete task via RPC: ${rpcErr.message}`);
  }

  // If already logged previously (e.g., reopened and re-completed), preserve original log entry untouched
  if (task.logged_to_daily_log_id) {
    const { error } = await supabase
      .from('qc_tasks')
      .update({ status: 'Done', completed_at: new Date().toISOString() })
      .eq('id', task.id)
      .eq('owner_user_id', ownerId);
    if (error) throw new Error(`Failed to mark task Done: ${error.message}`);
    console.log(
      `Marked "${task.title}" as Done (already logged to Daily Log ${task.logged_to_daily_log_date}; no duplicate added).`
    );
    return;
  }

  let projectName = '';
  if (task.project_id) {
    const { data: proj } = await supabase
      .from('projects')
      .select('name')
      .eq('id', task.project_id)
      .maybeSingle();
    projectName = proj?.name || '';
  }

  const newEntry = {
    task_id: task.id,
    project_id: task.project_id || null,
    project_name: projectName,
    description: task.title,
    source_space: task.source_space_name || null,
    added_at: new Date().toISOString(),
  };

  const { data: existingLog } = await supabase
    .from('daily_work_logs')
    .select('id, project_id, projects_touched, off_chat_tasks, status, summary')
    .eq('log_date', logDate)
    .eq('logged_by', ownerId)
    .maybeSingle();

  let logId = existingLog?.id || null;
  if (!existingLog) {
    const { data: created, error: createErr } = await supabase
      .from('daily_work_logs')
      .insert({
        log_date: logDate,
        logged_by: ownerId,
        project_id: task.project_id || null,
        projects_touched: task.project_id ? [task.project_id] : [],
        status: 'Published',
        summary: 'Daily QC work log',
        off_chat_tasks: [newEntry],
      })
      .select('id')
      .single();
    if (createErr) throw new Error(`Failed to create daily work log: ${createErr.message}`);
    logId = created.id;
  } else {
    const prevTasks = Array.isArray(existingLog.off_chat_tasks) ? existingLog.off_chat_tasks : [];
    const alreadyPresent = prevTasks.some((item) => item?.task_id === task.id);
    if (!alreadyPresent) {
      const prevTouched = Array.isArray(existingLog.projects_touched)
        ? existingLog.projects_touched
        : [];
      const nextTouched = task.project_id
        ? Array.from(new Set([...prevTouched, task.project_id]))
        : prevTouched;

      const { error: updLogErr } = await supabase
        .from('daily_work_logs')
        .update({
          off_chat_tasks: [...prevTasks, newEntry],
          projects_touched: nextTouched,
          project_id: existingLog.project_id || task.project_id || null,
        })
        .eq('id', existingLog.id);
      if (updLogErr) throw new Error(`Failed to update daily work log: ${updLogErr.message}`);
    }
  }

  const { error: taskErr } = await supabase
    .from('qc_tasks')
    .update({
      status: 'Done',
      completed_at: new Date().toISOString(),
      logged_to_daily_log_id: logId,
      logged_to_daily_log_date: logDate,
    })
    .eq('id', task.id)
    .eq('owner_user_id', ownerId);

  if (taskErr) throw new Error(`Daily log updated, but failed to update qc_tasks: ${taskErr.message}`);
  console.log(`Marked "${task.title}" as Done and logged it to Daily Log (${logDate}).`);
}

async function handleList(supabase, ownerId, outputJson) {
  const [drafts, tasks, { data: projects }] = await Promise.all([
    fetchPendingDrafts(supabase, ownerId),
    fetchOpenTasks(supabase, ownerId),
    supabase.from('projects').select('id, name, slug'),
  ]);

  const projMap = new Map();
  for (const p of projects || []) projMap.set(p.id, p.name);

  if (outputJson) {
    console.log(JSON.stringify({ pendingDrafts: drafts, openTasks: tasks }, null, 2));
    return;
  }

  console.log(`\n=== Pending Chat Task Drafts (${drafts.length}) ===`);
  if (drafts.length === 0) {
    console.log('  (None pending)');
  } else {
    drafts.forEach((d, i) => {
      const proj = d.project_id ? ` [${projMap.get(d.project_id) || 'Project'}]` : '';
      console.log(`  #${i + 1}${proj} ${d.suggested_title}`);
      console.log(`      Space: ${d.source_space_name} · From: ${d.sender_name || 'Member'} · id: ${d.id}`);
    });
  }

  console.log(`\n=== Active QC Tasks (${tasks.length}) ===`);
  if (tasks.length === 0) {
    console.log('  (No open tasks)');
  } else {
    tasks.forEach((t, i) => {
      const proj = t.project_id ? ` [${projMap.get(t.project_id) || 'Project'}]` : '';
      const loggedNote = t.logged_to_daily_log_date
        ? ` (Logged to Daily Log ${t.logged_to_daily_log_date})`
        : '';
      console.log(`  #${i + 1} [${t.status} · ${t.priority}]${proj} ${t.title}${loggedNote}`);
      console.log(`      id: ${t.id}`);
    });
  }
  console.log('');
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  loadSupabaseEnv();
  const supabase = createServiceClient();
  const ownerId = await resolveOwner(supabase);

  if (cliArgs.add) {
    await handleAddDraft(supabase, ownerId, cliArgs);
  } else if (cliArgs.discard) {
    await handleDiscardDraft(supabase, ownerId, cliArgs.discard);
  } else if (cliArgs.done) {
    await handleDoneTask(supabase, ownerId, cliArgs);
  } else {
    await handleList(supabase, ownerId, Boolean(cliArgs.json));
  }
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
