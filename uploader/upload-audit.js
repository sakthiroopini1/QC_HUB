'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  chunkArray,
  createServiceClient,
  ensureProjectContext,
  parseCliArgs,
  resolveRuntimeContext,
  resolveUserIdByEmail,
  sanitizeLog,
  slugify,
  uploadScreenshotsBounded,
} = require('./config');

function printHelp() {
  console.log(`
Usage: npm run audit:upload -- [options]

Options:
  --project-dir=<path>   Target workspace containing qc-project.json (default: cwd)
  --env=<env>            Environment: Dev | Beta | Staging | Prod
  --release=<name>       Release name
  --build=<version>      Build version
  --dry-run              Parse and compute medians locally without writing to Supabase
  --help                 Show this help message
`);
}

function median(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 0
    ? Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(2))
    : Number(nums[mid].toFixed(2));
}

function computeUxScorePct(uxItem) {
  if (!uxItem || typeof uxItem !== 'object') return null;
  // Format B (Site Manager): numeric `score` out of 10
  if (typeof uxItem.score === 'number' && Number.isFinite(uxItem.score)) {
    const pct = uxItem.score <= 10 ? uxItem.score * 10 : uxItem.score;
    return Number(Math.min(100, pct).toFixed(2));
  }
  // Format A (LBSCS): `scores` object on 0..2 scale per category
  const scoresObj = uxItem.scores;
  if (!scoresObj || typeof scoresObj !== 'object') return null;
  const vals = Object.values(scoresObj).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (vals.length === 0) return null;
  const maxPerCat = vals.some((v) => v > 2) ? 100 : 2;
  const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
  return Number(Math.min(100, (avg / maxPerCat) * 100).toFixed(2));
}

function resolveModuleName(rawMod, projectConfig) {
  const cleaned = String(rawMod || 'General').replace(/Module$/i, '').trim();
  const mapped =
    projectConfig.modules?.[cleaned.toLowerCase()] ||
    projectConfig.modules?.[slugify(cleaned)];
  if (mapped) return mapped;
  const prefix = projectConfig.modulePrefix || '';
  if (prefix && !cleaned.toLowerCase().startsWith(prefix.toLowerCase())) {
    return `${prefix}${cleaned}`;
  }
  return cleaned;
}

/**
 * Normalizes both LBSCS (`pages` + `uxData.screens`) and Site Manager (`screens` + `uxData.ratings`)
 * audit JSON structures into one unified array.
 */
function normalizeAuditPages(perfData, uxData, projectDir, projectConfig) {
  const uxMap = new Map();
  for (const s of uxData.screens || []) {
    if (s.screenId) uxMap.set(String(s.screenId).toLowerCase(), s);
  }
  for (const r of uxData.ratings || []) {
    if (r.screenId && (!r.platform || String(r.platform).toUpperCase() === 'WEB')) {
      uxMap.set(String(r.screenId).toLowerCase(), r);
    }
  }

  const rawPages = Array.isArray(perfData.pages)
    ? perfData.pages
    : Array.isArray(perfData.screens)
    ? perfData.screens
    : [];

  const screenshotsDir = projectConfig.auditScreenshotsDir
    ? path.resolve(projectDir, projectConfig.auditScreenshotsDir)
    : null;

  return rawPages.map((p, idx) => {
    const screenCode = p.screenId || `screen-${p.index ?? idx + 1}`;
    const ux = uxMap.get(String(screenCode).toLowerCase()) || {};
    const nav = p.navigation || {};
    const dom = p.dom || {};

    let localShot = p.viewportScreenshot
      ? path.isAbsolute(p.viewportScreenshot)
        ? p.viewportScreenshot
        : path.resolve(projectDir, p.viewportScreenshot)
      : null;

    if (!localShot && screenshotsDir) {
      const candidate = path.join(screenshotsDir, `${String(screenCode).toLowerCase()}.png`);
      if (fs.existsSync(candidate)) localShot = candidate;
    }

    const defects = Array.isArray(ux.defects)
      ? ux.defects
      : ux.findings
      ? [{ category: 'Visual & Usability', severity: ux.score < 7 ? 'high' : 'medium', detail: ux.findings }]
      : [];

    const loadMs = nav.effectiveFullLoadMs ?? nav.loadEventEndMs ?? p.loadTimeMs ?? null;

    return {
      screenCode,
      screenName: p.screenName || screenCode,
      moduleName: resolveModuleName(p.module, projectConfig),
      routeUrl: p.finalUrl || p.url || '',
      ttfbMs: nav.ttfbMs ?? null,
      fcpMs: nav.fcpMs ?? null,
      domContentLoadedMs: nav.domContentLoadedMs ?? null,
      loadEventEndMs: nav.loadEventEndMs ?? p.loadTimeMs ?? null,
      effectiveFullLoadMs: loadMs,
      totalPageWeightKb: nav.totalPageWeightKB ?? null,
      resourceCount: Number(nav.resourceCount) || 0,
      failedRequestsCount: Array.isArray(p.failedRequests)
        ? p.failedRequests.length
        : Number(p.failedRequestsCount) || 0,
      horizontalOverflow: Boolean(dom.horizontalOverflow),
      smallTargetsCount: Number(dom.smallTargetsCount) || 0,
      uxScorePct: computeUxScorePct(ux),
      uxScores: ux.scores || (typeof ux.score === 'number' ? { overall: ux.score } : {}),
      defects,
      uxImprovements: Array.isArray(ux.uxImprovements) ? ux.uxImprovements : [],
      cleanCategories: Array.isArray(ux.cleanCategories) ? ux.cleanCategories : [],
      localScreenshot: localShot,
    };
  });
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const { projectDir, projectConfig, runtimeMeta } = resolveRuntimeContext(cliArgs);
  const perfFile = path.resolve(projectDir, projectConfig.auditPerformanceFile || 'audit/audit-raw-data.json');
  const uxFile = path.resolve(projectDir, projectConfig.auditUiUxFile || 'audit/ui-ux-audit-data.json');

  if (!fs.existsSync(perfFile)) {
    throw new Error(`Performance audit file not found: ${perfFile}`);
  }

  const perfData = JSON.parse(fs.readFileSync(perfFile, 'utf8'));
  const uxData = fs.existsSync(uxFile) ? JSON.parse(fs.readFileSync(uxFile, 'utf8')) : { screens: [] };
  const pages = normalizeAuditPages(perfData, uxData, projectDir, projectConfig);

  const ttfbs = pages.map((p) => p.ttfbMs);
  const fcps = pages.map((p) => p.fcpMs);
  const loads = pages.map((p) => p.effectiveFullLoadMs);
  const weights = pages.map((p) => p.totalPageWeightKb);
  const uxScoresPct = pages.map((p) => p.uxScorePct).filter((v) => v !== null);
  const avgUxScore =
    uxScoresPct.length > 0
      ? Number((uxScoresPct.reduce((a, b) => a + b, 0) / uxScoresPct.length).toFixed(2))
      : null;

  if (cliArgs['dry-run']) {
    console.log(
      `[DRY RUN] Audit for ${projectConfig.projectSlug}: ${pages.length} screens, median Load=${median(loads)}ms, Avg UX=${avgUxScore}%, screenshots=${pages.filter((p) => p.localScreenshot).length}`
    );
    return;
  }

  const supabase = createServiceClient();
  const executedBy = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
  const { project, moduleMap, release } = await ensureProjectContext(supabase, projectConfig, runtimeMeta);

  // 1. Ensure audit modules exist & batch upsert screens
  const extraModuleEntries = new Map();
  for (const p of pages) {
    const modSlug = slugify(p.moduleName);
    if (modSlug && !moduleMap.has(modSlug) && !extraModuleEntries.has(modSlug)) {
      extraModuleEntries.set(modSlug, {
        project_id: project.id,
        slug: modSlug,
        name: p.moduleName,
      });
    }
  }
  if (extraModuleEntries.size > 0) {
    const { data: addedMods, error: modErr } = await supabase
      .from('modules')
      .upsert(Array.from(extraModuleEntries.values()), { onConflict: 'project_id,slug' })
      .select('id, slug, name');
    if (modErr) throw new Error(`Failed to upsert audit modules: ${modErr.message}`);
    for (const m of addedMods || []) {
      moduleMap.set(m.slug, m.id);
    }
  }

  const screenPayloads = [];
  const seenScreens = new Set();
  for (const p of pages) {
    if (seenScreens.has(p.screenCode)) continue;
    seenScreens.add(p.screenCode);
    screenPayloads.push({
      project_id: project.id,
      module_id: moduleMap.get(slugify(p.moduleName)) || null,
      screen_code: p.screenCode,
      name: p.screenName,
      route_url: p.routeUrl,
    });
  }

  const screenIdMap = new Map();
  for (const batch of chunkArray(screenPayloads, 200)) {
    const { data, error } = await supabase
      .from('screens')
      .upsert(batch, { onConflict: 'project_id,screen_code' })
      .select('id, screen_code');
    if (error) throw new Error(`Failed to upsert screens: ${error.message}`);
    for (const row of data || []) {
      screenIdMap.set(row.screen_code, row.id);
    }
  }

  // 2. Upload viewport screenshots with bounded concurrency (max 4)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const screenshotJobs = pages
    .filter((p) => p.localScreenshot)
    .map((p) => ({
      localPath: p.localScreenshot,
      storageSubPath: `audits/${stamp}/${p.screenCode}${path.extname(p.localScreenshot) || '.png'}`,
    }));

  const uploadedScreenshots = await uploadScreenshotsBounded(supabase, project.id, screenshotJobs, 4);

  // 3. Insert audit_run
  const { data: auditRun, error: arErr } = await supabase
    .from('audit_runs')
    .insert({
      project_id: project.id,
      release_id: release.id,
      environment: runtimeMeta.environment,
      build_version: runtimeMeta.buildVersion,
      viewport: perfData.viewport || '1440x900',
      cache_mode: perfData.cacheMode || 'cold-cache',
      total_screens: pages.length,
      median_ttfb_ms: median(ttfbs),
      median_fcp_ms: median(fcps),
      median_load_ms: median(loads),
      median_page_weight_kb: median(weights),
      avg_ux_score: avgUxScore,
      batch_global_notes: Array.isArray(uxData.batchGlobalNotes) ? uxData.batchGlobalNotes : [],
      executed_by: executedBy,
    })
    .select('id')
    .single();

  if (arErr) throw new Error(`Failed to insert audit_run: ${arErr.message}`);

  // 4. Batch insert audit_screen_results
  const screenResults = pages.map((p) => ({
    audit_run_id: auditRun.id,
    project_id: project.id,
    module_id: moduleMap.get(slugify(p.moduleName)) || null,
    screen_id: screenIdMap.get(p.screenCode) || null,
    screen_code: p.screenCode,
    screen_name: p.screenName,
    route_url: p.routeUrl,
    ttfb_ms: p.ttfbMs,
    fcp_ms: p.fcpMs,
    dom_content_loaded_ms: p.domContentLoadedMs,
    load_event_end_ms: p.loadEventEndMs,
    effective_full_load_ms: p.effectiveFullLoadMs,
    total_page_weight_kb: p.totalPageWeightKb,
    resource_count: p.resourceCount,
    failed_requests_count: p.failedRequestsCount,
    horizontal_overflow: p.horizontalOverflow,
    small_targets_count: p.smallTargetsCount,
    ux_score_pct: p.uxScorePct,
    ux_scores: p.uxScores,
    defects: p.defects,
    ux_improvements: p.uxImprovements,
    clean_categories: p.cleanCategories,
    screenshot_path: p.localScreenshot ? uploadedScreenshots.get(p.localScreenshot) || null : null,
  }));

  for (const batch of chunkArray(screenResults, 100)) {
    const { error } = await supabase.from('audit_screen_results').insert(batch);
    if (error) throw new Error(`Failed to insert audit_screen_results batch: ${error.message}`);
  }

  console.log(
    `Uploaded audit ${auditRun.id} for ${project.name}: ${pages.length} screens (Median Load ${median(loads)}ms, Avg UX ${avgUxScore}%, ${uploadedScreenshots.size} screenshots uploaded${uploadedScreenshots.failedCount ? `, ${uploadedScreenshots.failedCount} failed` : ''}).`
  );
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
