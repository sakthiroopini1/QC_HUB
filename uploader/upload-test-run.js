'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { classifyFailure, normalizeStatus } = require('./classify-failure');
const {
  cleanTestTitleToExpected,
  formatPlainEnglishBugDescription,
  humanizePlaywrightFailure,
  sanitizeForBeginner,
  stripAnsi,
} = require('./humanize-qa');
const { loadProjectSpecMetadata, lookupSpecMetadata, normalizePriority } = require('./spec-metadata');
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
Usage: npm run qc:upload -- [options]

Options:
  --project-dir=<path>   Target Playwright workspace containing qc-project.json (default: cwd)
  --file=<path>          Override results JSON path (default: qc-project.json resultsFile)
  --release=<name>       Release/sprint name (default: qc-project.json defaultRelease)
  --env=<env>            Environment: Dev | Beta | Staging | Prod
  --build=<version>      Build version string
  --url=<url>            Staging/App URL
  --branch=<branch>      Git branch name
  --label=<label>        Optional run label
  --dry-run              Parse and classify locally without writing to Supabase
  --help                 Show this help message
`);
}

function sanitizeErrorForStorage(raw) {
  if (!raw) return '';
  return sanitizeLog(stripAnsi(String(raw)))
    .replace(/[A-Za-z]:\\Users\\[^\\\s"')]+/gi, '<LOCAL_USER>')
    .replace(/\/Users\/[^/\s"')]+/g, '<LOCAL_USER>')
    .replace(/\/home\/[^/\s"')]+/g, '<LOCAL_USER>')
    .replace(/file:\/\/\/[A-Za-z]:\/[^\s"')]+/gi, '<LOCAL_FILE>')
    .trim()
    .slice(0, 4000);
}

function collectPlaywrightTests(suites, parentTitles = [], out = []) {
  if (!Array.isArray(suites)) return out;
  for (const suite of suites) {
    const nextTitles = suite.title && !suite.title.endsWith('.js') && !suite.title.endsWith('.ts')
      ? [...parentTitles, suite.title]
      : parentTitles;

    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        const specTitle = spec.title || '';
        const specFile = suite.file || spec.file || '';
        for (const test of spec.tests || []) {
          const results = Array.isArray(test.results) ? test.results : [];
          const lastResult = results[results.length - 1] || {};
          const rawStatus = lastResult.status || test.status || (spec.ok ? 'passed' : 'failed');
          const status = normalizeStatus(rawStatus) || (spec.ok ? 'passed' : 'failed');
          const hasInRunRetry =
            String(test.status || '').toLowerCase() === 'flaky' ||
            (results.length > 1 &&
              results.some((r) => normalizeStatus(r?.status) === 'failed') &&
              status === 'passed');
          const durationMs = results.reduce((sum, r) => sum + (Number(r.duration) || 0), 0);
          const annotations = [
            ...(Array.isArray(test.annotations) ? test.annotations : []),
            ...(Array.isArray(lastResult.annotations) ? lastResult.annotations : []),
          ];
          const tags = Array.isArray(test.tags) ? test.tags : [];
          const projectName = test.projectName || test.projectId || 'default';
          const errObj = lastResult.error || (Array.isArray(lastResult.errors) ? lastResult.errors[0] : null);
          const errorMessage = errObj?.message || errObj?.stack || '';
          const attachments = Array.isArray(lastResult.attachments) ? lastResult.attachments : [];
          const imgAttachment = attachments.find(
            (a) => a.path && /\.(png|jpe?g|webp)$/i.test(a.path)
          );

          const fullTitle = [...nextTitles, specTitle].filter(Boolean).join(' > ');
          const specCodeMatch = specTitle.match(/\b([A-Z]{2,8}[-_][A-Z0-9_-]{2,})\b/);
          const fullCodeMatch = fullTitle.match(/\b([A-Z]{2,8}[-_][A-Z0-9_-]{2,})\b/);
          const codeMatch = specCodeMatch || fullCodeMatch;
          const testCode = codeMatch
            ? codeMatch[1]
            : `${slugify(projectName)}-${slugify(specFile || 'spec')}-${slugify(specTitle)}`.slice(0, 100);

          out.push({
            projectName,
            specFile,
            testCode,
            title: fullTitle || specTitle || testCode,
            tags,
            annotations,
            rawStatus: status,
            hasInRunRetry,
            durationMs: Math.round(durationMs),
            errorMessage: sanitizeErrorForStorage(errorMessage),
            screenshotLocalPath: imgAttachment?.path || null,
          });
        }
      }
    }

    if (Array.isArray(suite.suites)) {
      collectPlaywrightTests(suite.suites, nextTitles, out);
    }
  }
  return out;
}

function normalizeTcKey(code) {
  return String(code || '').trim().toUpperCase();
}

async function fetchPreviousRunStatuses(supabase, projectId) {
  const { data: prevRun, error: runErr } = await supabase
    .from('test_runs')
    .select('id, executed_at, build_version, run_label, total_tests, failed')
    .eq('project_id', projectId)
    .order('executed_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (runErr) throw new Error(`Failed to fetch previous test_run: ${runErr.message}`);
  if (!prevRun) return { prevRun: null, prevStatusByTcKey: new Map() };

  const prevStatusByTcKey = new Map();
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('test_results')
      .select('test_code, status')
      .eq('run_id', prevRun.id)
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Failed to fetch previous test_results: ${error.message}`);
    if (!data || data.length === 0) break;
    for (const row of data) {
      const key = normalizeTcKey(row.test_code);
      if (!key) continue;
      // If duplicate test_code exists in a run, preserve 'failed' if any failed
      const existing = prevStatusByTcKey.get(key);
      if (!existing || row.status === 'failed') {
        prevStatusByTcKey.set(key, row.status);
      }
    }
    if (data.length < pageSize) break;
    from += pageSize;
  }

  return { prevRun, prevStatusByTcKey };
}

async function fetchExistingBugs(supabase, projectId) {
  let hasRunCountCol = true;
  let hasTcIdCol = true;
  let { data, error } = await supabase
    .from('bugs')
    .select('id, bug_key, tc_id, test_case_id, status, run_count, screenshot_paths, test_case:test_cases!bugs_test_case_id_fkey(test_code)')
    .eq('project_id', projectId)
    .limit(2000);

  if (error && /run_count|tc_id|column|schema cache/i.test(error.message)) {
    if (/run_count/i.test(error.message)) hasRunCountCol = false;
    if (/tc_id/i.test(error.message)) hasTcIdCol = false;

    const tryWithTcId = hasTcIdCol
      ? 'id, bug_key, tc_id, test_case_id, status, screenshot_paths, test_case:test_cases!bugs_test_case_id_fkey(test_code)'
      : 'id, bug_key, test_case_id, status, screenshot_paths, test_case:test_cases!bugs_test_case_id_fkey(test_code)';
    const second = await supabase
      .from('bugs')
      .select(tryWithTcId)
      .eq('project_id', projectId)
      .limit(2000);
    data = second.data;
    error = second.error;

    if (error && /tc_id|column|schema cache/i.test(error.message)) {
      hasTcIdCol = false;
      hasRunCountCol = false;
      const third = await supabase
        .from('bugs')
        .select('id, bug_key, test_case_id, status, screenshot_paths, test_case:test_cases!bugs_test_case_id_fkey(test_code)')
        .eq('project_id', projectId)
        .limit(2000);
      data = third.data;
      error = third.error;
    }
  }

  if (error) throw new Error(`Failed to fetch existing bugs: ${error.message}`);

  const openBugsByTcKey = new Map();
  const allBugsByKey = new Map();
  for (const bug of data || []) {
    allBugsByKey.set(bug.bug_key, bug);
    if (bug.status === 'Verified / Closed') continue;
    const primaryKey = normalizeTcKey(bug.tc_id);
    const linkedTcKey = normalizeTcKey(bug.test_case?.test_code);
    const derivedKey = normalizeTcKey(String(bug.bug_key || '').replace(/^(RUN|ANN)-/i, ''));
    const keys = new Set([primaryKey, linkedTcKey, derivedKey].filter(Boolean));
    for (const k of keys) {
      if (!openBugsByTcKey.has(k)) openBugsByTcKey.set(k, []);
      openBugsByTcKey.get(k).push(bug);
    }
  }

  return { bugs: data || [], openBugsByTcKey, allBugsByKey, hasRunCountCol, hasTcIdCol };
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const { projectDir, projectConfig, runtimeMeta } = resolveRuntimeContext(cliArgs);
  const resultsRel = cliArgs.file || projectConfig.resultsFile || 'test-results/results.json';
  let resultsPath = path.isAbsolute(resultsRel) ? resultsRel : path.resolve(projectDir, resultsRel);

  if (!fs.existsSync(resultsPath) && !cliArgs.file) {
    const fallbackResults = path.resolve(projectDir, 'test-results/results.json');
    if (fs.existsSync(fallbackResults)) {
      console.log(`Note: ${resultsRel} not found; using test-results/results.json instead.`);
      resultsPath = fallbackResults;
    }
  }

  if (!fs.existsSync(resultsPath)) {
    throw new Error(`Results file not found: ${resultsPath}`);
  }

  const rawJsonText = fs.readFileSync(resultsPath, 'utf8');
  const rawJson = JSON.parse(rawJsonText);
  const parsedTests = collectPlaywrightTests(rawJson.suites || []);
  const specMetaIndex = loadProjectSpecMetadata(projectDir);
  const isDryRun = Boolean(cliArgs['dry-run']);

  const supabase = createServiceClient();
  let project = null;
  let moduleMap = new Map();
  let release = null;
  let executedBy = null;

  if (isDryRun) {
    const { data: projRow, error: projErr } = await supabase
      .from('projects')
      .select('id, slug, name')
      .eq('slug', projectConfig.projectSlug)
      .maybeSingle();
    if (projErr) {
      throw new Error(`Failed to query project in Supabase: ${projErr.message}`);
    }
    project = projRow || null;
  } else {
    executedBy = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
    const ctx = await ensureProjectContext(supabase, projectConfig, runtimeMeta);
    project = ctx.project;
    moduleMap = ctx.moduleMap;
    release = ctx.release;
  }

  // Compute deterministic SHA-256 idempotency_key from results.json + run metadata
  const resultsContentHash = crypto.createHash('sha256').update(rawJsonText).digest('hex');
  const idempotencyKey = project
    ? crypto
        .createHash('sha256')
        .update(
          JSON.stringify({
            projectId: project.id,
            environment: runtimeMeta.environment,
            releaseName: runtimeMeta.releaseName,
            buildVersion: runtimeMeta.buildVersion,
            resultsContentHash,
          })
        )
        .digest('hex')
    : null;

  // Early idempotency check before uploading screenshots to avoid orphaned files on replay
  if (!isDryRun && project && idempotencyKey) {
    const { data: existingRun, error: idemErr } = await supabase
      .from('test_runs')
      .select('id')
      .eq('project_id', project.id)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (!idemErr && existingRun?.id) {
      console.log(
        `Run already ingested (idempotent replay): ${existingRun.id}. Skipping duplicate upload and bug updates.`
      );
      return;
    }
  }

  // Fetch previous run results & existing bugs for tc_id matching
  const { prevRun, prevStatusByTcKey } = project
    ? await fetchPreviousRunStatuses(supabase, project.id)
    : { prevRun: null, prevStatusByTcKey: new Map() };
  const { openBugsByTcKey, allBugsByKey, hasRunCountCol, hasTcIdCol } = project
    ? await fetchExistingBugs(supabase, project.id)
    : { openBugsByTcKey: new Map(), allBugsByKey: new Map(), hasRunCountCol: true, hasTcIdCol: true };

  // Evaluate tc_id sync plan across all parsed tests
  let retestedPassedCount = 0;
  const retestedPassedTcIds = [];
  const bugsToCloseMap = new Map(); // bug.id -> { bug, tcId }
  const bugsToIncrementMap = new Map(); // bug.id -> { bug, tcId }
  const repeatFailuresWithoutBug = new Set(); // tcKey already failed in prev run with no open bug
  const brandNewFailuresByTcKey = new Map(); // tcKey -> test (did NOT fail in prev run & no open bug)
  let screenshotsSkippedForExisting = 0;
  let screenshotsToUploadForNew = 0;

  for (const t of parsedTests) {
    const tcKey = normalizeTcKey(t.testCode);
    const prevStatus = prevStatusByTcKey.get(tcKey) || null;
    const matchingOpenBugs = openBugsByTcKey.get(tcKey) || [];

    if (prevStatus === 'failed' && t.rawStatus === 'passed') {
      retestedPassedCount += 1;
      retestedPassedTcIds.push(t.testCode);
      for (const bug of matchingOpenBugs) {
        bugsToCloseMap.set(bug.id, { bug, tcId: t.testCode });
      }
    } else if (t.rawStatus === 'failed') {
      if (matchingOpenBugs.length > 0) {
        for (const bug of matchingOpenBugs) {
          bugsToIncrementMap.set(bug.id, { bug, tcId: t.testCode });
        }
        if (t.screenshotLocalPath) screenshotsSkippedForExisting += 1;
      } else if (prevStatus === 'failed') {
        // Already failed in the previous run — do not auto-create a new bug or re-upload screenshot
        repeatFailuresWithoutBug.add(tcKey);
        if (t.screenshotLocalPath) screenshotsSkippedForExisting += 1;
      } else if (!brandNewFailuresByTcKey.has(tcKey)) {
        brandNewFailuresByTcKey.set(tcKey, t);
        if (t.screenshotLocalPath) {
          const absImg = path.isAbsolute(t.screenshotLocalPath)
            ? t.screenshotLocalPath
            : path.resolve(projectDir, t.screenshotLocalPath);
          if (fs.existsSync(absImg)) screenshotsToUploadForNew += 1;
        }
      }
    }
  }

  if (isDryRun) {
    const counts = parsedTests.reduce(
      (acc, t) => {
        acc[t.rawStatus] = (acc[t.rawStatus] || 0) + 1;
        return acc;
      },
      { passed: 0, failed: 0, skipped: 0, blocked: 0 }
    );
    const matchedMeta = parsedTests.filter((t) => lookupSpecMetadata(specMetaIndex, t)).length;
    console.log(`\n==================== DRY-RUN SYNC SUMMARY ====================`);
    console.log(
      `Project: ${projectConfig.projectName} (${projectConfig.projectSlug}) | Env: ${runtimeMeta.environment} | Release: ${runtimeMeta.releaseName}`
    );
    console.log(
      `Results File: ${path.relative(projectDir, resultsPath)} (${matchedMeta} matched @testcase metadata)`
    );
    console.log(
      `Previous Run: ${prevRun ? `${prevRun.id} (${prevRun.executed_at}, ${prevRun.total_tests} tests, ${prevRun.failed} failed)` : 'None found'}`
    );
    console.log(`--------------------------------------------------------------`);
    console.log(`Total tests processed:          ${parsedTests.length}`);
    console.log(
      `  Breakdown:                    ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.blocked} blocked`
    );
    console.log(`Earlier failures now passed:    ${retestedPassedCount} (retested_passed_count)`);
    console.log(`  Linked open bugs to close:    ${bugsToCloseMap.size} (status -> Verified / Closed)`);
    console.log(`Existing open bugs still failing: ${bugsToIncrementMap.size} (run_count + 1)`);
    console.log(`Repeat failures from prev run:  ${repeatFailuresWithoutBug.size} (no bug auto-created; screenshots skipped total: ${screenshotsSkippedForExisting})`);
    console.log(`Brand-new failures:             ${brandNewFailuresByTcKey.size} (new bugs to create, screenshots to upload: ${screenshotsToUploadForNew})`);
    if (!hasRunCountCol || !hasTcIdCol) {
      const missing = [!hasTcIdCol && 'bugs.tc_id', !hasRunCountCol && 'bugs.run_count']
        .filter(Boolean)
        .join(', ');
      console.log(`Note: Optional DB column(s) not yet migrated (${missing}); matching via test_case_id/bug_key fallback.`);
    }
    if (retestedPassedTcIds.length > 0) {
      console.log(`  Sample re-tested & passed:    ${retestedPassedTcIds.slice(0, 10).join(', ')}${retestedPassedTcIds.length > 10 ? ` (+${retestedPassedTcIds.length - 10} more)` : ''}`);
    }
    if (bugsToCloseMap.size > 0) {
      const closeKeys = Array.from(bugsToCloseMap.values()).map((x) => `${x.bug.bug_key} (${x.tcId})`);
      console.log(`  Bugs to auto-close:           ${closeKeys.slice(0, 10).join(', ')}${closeKeys.length > 10 ? ` (+${closeKeys.length - 10} more)` : ''}`);
    }
    if (bugsToIncrementMap.size > 0) {
      const incKeys = Array.from(bugsToIncrementMap.values()).map((x) => `${x.bug.bug_key} (${x.tcId})`);
      console.log(`  Existing bugs incrementing:   ${incKeys.slice(0, 10).join(', ')}${incKeys.length > 10 ? ` (+${incKeys.length - 10} more)` : ''}`);
    }
    if (brandNewFailuresByTcKey.size > 0) {
      const newKeys = Array.from(brandNewFailuresByTcKey.values()).map((t) => t.testCode);
      console.log(`  Sample brand-new failures:    ${newKeys.slice(0, 10).join(', ')}${newKeys.length > 10 ? ` (+${newKeys.length - 10} more)` : ''}`);
    }
    console.log(`==============================================================\n`);
    return;
  }

  // 1. Batch upsert test_cases with all 9 canonical test case fields (zero N+1)
  const uniqueCasesMap = new Map();
  for (const t of parsedTests) {
    if (!uniqueCasesMap.has(t.testCode)) {
      const modId = moduleMap.get(t.projectName.toLowerCase()) || null;
      const meta = lookupSpecMetadata(specMetaIndex, t);
      const cleanScenario = meta?.scenario || cleanTestTitleToExpected(t.title).replace(/\.$/, '');
      const testType = meta?.testType || (t.tags[0] ? String(t.tags[0]).replace(/^@/, '') : 'Functional');
      const priority = normalizePriority(meta?.priority || 'Medium');
      const preconditions = meta?.preconditions || `User is signed in to ${projectConfig.projectName} with access to this module.`;
      const testSteps = meta?.testSteps || `1. Open ${projectConfig.projectName}.\n2. Perform the steps for "${cleanScenario}".\n3. Verify the screen outcome.`;
      const expectedResult = meta?.expectedResult || cleanTestTitleToExpected(t.title);

      uniqueCasesMap.set(t.testCode, {
        project_id: project.id,
        module_id: modId,
        test_code: t.testCode,
        title: t.title,
        scenario: cleanScenario,
        test_type: testType,
        execution_type: 'automated',
        category: testType,
        priority,
        preconditions,
        test_steps: testSteps,
        expected_result: expectedResult,
        spec_file: t.specFile || meta?.specFile || '',
      });
    }
  }

  const testCaseIdMap = new Map();
  for (const batch of chunkArray(Array.from(uniqueCasesMap.values()), 200)) {
    const { data, error } = await supabase
      .from('test_cases')
      .upsert(batch, { onConflict: 'project_id,test_code' })
      .select('id, test_code');
    if (error) throw new Error(`Failed to upsert test_cases: ${error.message}`);
    for (const row of data || []) {
      testCaseIdMap.set(row.test_code, row.id);
    }
  }

  // 2. Batch fetch prior test case statuses from v_test_case_latest_status
  const historyMap = new Map();
  const tcIds = Array.from(testCaseIdMap.values());
  for (const idBatch of chunkArray(tcIds, 200)) {
    const { data, error } = await supabase
      .from('v_test_case_latest_status')
      .select('test_case_id, latest_status, recent_5_statuses')
      .eq('project_id', project.id)
      .in('test_case_id', idBatch);
    if (error) throw new Error(`Failed to fetch test case history: ${error.message}`);
    for (const row of data || []) {
      historyMap.set(row.test_case_id, row);
    }
  }

  // 3. Upload failure screenshots ONLY for brand-new failures (skip already-open bugs and passed tests)
  const runStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const screenshotJobs = Array.from(brandNewFailuresByTcKey.values())
    .filter((t) => t.screenshotLocalPath)
    .map((t, idx) => ({
      localPath: path.isAbsolute(t.screenshotLocalPath)
        ? t.screenshotLocalPath
        : path.resolve(projectDir, t.screenshotLocalPath),
      storageSubPath: `runs/${runStamp}/${idx}-${path.basename(t.screenshotLocalPath)}`,
    }));

  const uploadedScreenshots = await uploadScreenshotsBounded(supabase, project.id, screenshotJobs, 4);

  // 4. Classify every test result
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let blocked = 0;
  let flaky = 0;
  let newBugsCount = 0;
  let existingIssuesCount = 0;
  let annotatedBugsCount = 0;
  let totalDurationMs = 0;

  const classifiedRows = parsedTests.map((t) => {
    const tcId = testCaseIdMap.get(t.testCode) || null;
    const tcKey = normalizeTcKey(t.testCode);
    const hist = tcId ? historyMap.get(tcId) : null;
    const prevStatus = prevStatusByTcKey.get(tcKey) || hist?.latest_status || null;
    const matchingOpenBugs = openBugsByTcKey.get(tcKey) || [];

    const cls = classifyFailure({
      currentStatus: t.rawStatus,
      previousStatus: prevStatus,
      recentStatuses: hist?.recent_5_statuses || [],
    });

    if (cls.status === 'passed') passed += 1;
    else if (cls.status === 'failed') failed += 1;
    else if (cls.status === 'skipped') skipped += 1;
    else if (cls.status === 'blocked') blocked += 1;

    const isFlaky = Boolean(cls.isFlaky || t.hasInRunRetry);
    if (isFlaky) flaky += 1;
    if (cls.status === 'failed') {
      if (matchingOpenBugs.length > 0 || cls.failureClassification === 'Existing Known Issue') {
        existingIssuesCount += 1;
      } else {
        newBugsCount += 1;
      }
    }

    const hasBugAnnotation = t.annotations.some((a) =>
      /bug|defect|known/i.test(String(a?.type || ''))
    );
    if (hasBugAnnotation) annotatedBugsCount += 1;

    totalDurationMs += t.durationMs;

    const resolvedLocalImg = t.screenshotLocalPath
      ? (path.isAbsolute(t.screenshotLocalPath)
          ? t.screenshotLocalPath
          : path.resolve(projectDir, t.screenshotLocalPath))
      : null;

    // For brand-new failures, use newly uploaded screenshot; for existing/repeat failures, skip re-uploading
    const screenshotPath =
      cls.status === 'failed'
        ? matchingOpenBugs.length > 0
          ? matchingOpenBugs[0]?.screenshot_paths?.[0] || null
          : repeatFailuresWithoutBug.has(tcKey)
          ? null
          : resolvedLocalImg
          ? uploadedScreenshots.get(resolvedLocalImg) || null
          : null
        : null;

    const meta = lookupSpecMetadata(specMetaIndex, t);
    const modName =
      meta?.module ||
      projectConfig.modules?.[t.projectName.toLowerCase()] ||
      t.projectName ||
      projectConfig.projectName;
    const scenario = meta?.scenario || cleanTestTitleToExpected(t.title).replace(/\.$/, '');
    const testType = meta?.testType || (t.tags[0] ? String(t.tags[0]).replace(/^@/, '') : 'Functional');
    const priority = normalizePriority(meta?.priority || (cls.isRegression ? 'High' : 'Medium'));
    const preconditions =
      meta?.preconditions || `User is signed in to ${projectConfig.projectName} with access to ${modName}.`;
    const testSteps =
      meta?.testSteps || `1. Open ${modName} in ${projectConfig.projectName}.\n2. Execute "${scenario}".\n3. Verify the screen outcome.`;
    const expectedResult = meta?.expectedResult || cleanTestTitleToExpected(t.title);

    const annNote = (t.annotations || [])
      .filter((a) => /bug|defect|known/i.test(String(a?.type || '')) && (a?.description || a?.type))
      .map((a) => sanitizeForBeginner(a.description || a.type))
      .join(' | ');

    const friendly = humanizePlaywrightFailure({
      title: t.title,
      errorMessage: t.errorMessage,
      moduleName: modName,
      status: cls.status,
      expectedResult,
      annotationNote: annNote,
    });

    return {
      project_id: project.id,
      test_case_id: tcId,
      module_id: moduleMap.get(t.projectName.toLowerCase()) || null,
      test_code: t.testCode,
      title: t.title,
      scenario,
      test_type: testType,
      priority,
      preconditions,
      test_steps: testSteps,
      tags: t.tags,
      status: cls.status,
      failure_classification:
        cls.status === 'failed'
          ? matchingOpenBugs.length > 0
            ? 'Existing Known Issue'
            : cls.failureClassification || 'New Bug'
          : null,
      is_regression: cls.isRegression,
      is_flaky: isFlaky,
      duration_ms: t.durationMs,
      expected_result: expectedResult,
      actual_result: friendly.actualResult,
      error_message: cls.status === 'passed' ? '' : sanitizeErrorForStorage(t.errorMessage || '') || friendly.actualResult,
      screenshot_path: screenshotPath,
      annotations: t.annotations,
      _friendly: friendly,
    };
  });

  // 5. Build atomic ingestion payloads (test_runs + test_results + bug sync)
  const statsDuration = Number(rawJson?.stats?.duration);
  const runPayload = {
    release_id: release.id,
    environment: runtimeMeta.environment,
    staging_url: runtimeMeta.stagingUrl,
    git_branch: runtimeMeta.gitBranch,
    build_version: runtimeMeta.buildVersion,
    run_type: 'automated',
    run_label: cliArgs.label || `${projectConfig.projectName} — ${runtimeMeta.releaseName}`,
    module_scope: 'All Modules',
    total_tests: parsedTests.length,
    passed,
    failed,
    skipped,
    blocked,
    flaky,
    new_bugs_count: newBugsCount,
    existing_issues_count: existingIssuesCount,
    annotated_bugs_count: annotatedBugsCount,
    retested_passed_count: retestedPassedCount,
    review_summary: { retested_passed_count: retestedPassedCount },
    duration_ms: Number.isFinite(statsDuration) ? Math.round(statsDuration) : totalDurationMs,
  };

  const resultsPayload = classifiedRows.map(({ _friendly, project_id: _pid, ...r }) => r);

  // Build brand-new failure bug payloads (race-safe deduplication enforced by ingest_test_run RPC)
  const newBugPayloads = [];
  const seenNewTcKeys = new Set();
  for (const row of classifiedRows) {
    if (row.status !== 'failed') continue;
    const tcKey = normalizeTcKey(row.test_code);
    if (!brandNewFailuresByTcKey.has(tcKey) || seenNewTcKeys.has(tcKey)) continue;
    seenNewTcKeys.add(tcKey);

    const baseBugKey = `RUN-${row.test_code}`.slice(0, 48);
    // Avoid colliding with an already-closed bug_key if a bug regressed under the same key
    const bugKey = allBugsByKey.has(baseBugKey)
      ? `RUN-${row.test_code}-${Date.now().toString(36).slice(-4)}`.slice(0, 48)
      : baseBugKey;

    const friendly = row._friendly;
    const bugPriority = normalizePriority(row.priority || (row.is_regression ? 'High' : 'Medium'));

    newBugPayloads.push({
      module_id: row.module_id,
      release_found_id: release.id,
      test_case_id: row.test_case_id,
      bug_key: bugKey,
      tc_id: row.test_code,
      category: row.test_type || 'Functional',
      test_type: row.test_type || 'Functional',
      priority: bugPriority,
      severity: bugPriority,
      title: row.scenario || cleanTestTitleToExpected(row.title).replace(/\.$/, ''),
      scenario: row.scenario || cleanTestTitleToExpected(row.title).replace(/\.$/, ''),
      preconditions: row.preconditions || '',
      test_steps: row.test_steps || '',
      expected_result: row.expected_result || friendly.whatIsExpected,
      actual_result: row.actual_result || friendly.actualResult,
      description: formatPlainEnglishBugDescription({
        whatHappened: friendly.whatHappened,
        expected: row.expected_result || friendly.whatIsExpected,
        actual: row.actual_result || friendly.actualResult,
        rawError: row.error_message || '',
      }),
      repro_steps: `Expected: ${row.expected_result || friendly.whatIsExpected}\nWhat to do: ${friendly.whatToDo}`,
      staging_url: runtimeMeta.stagingUrl,
      git_branch: runtimeMeta.gitBranch,
      build_version: runtimeMeta.buildVersion,
      source: 'test_run_auto',
      screenshot_paths: row.screenshot_path ? [row.screenshot_path] : [],
    });
  }

  // 6. Execute atomic, idempotent ingestion via public.ingest_test_run RPC
  const { data: rpcResult, error: rpcErr } = await supabase.rpc('ingest_test_run', {
    p_project_id: project.id,
    p_idempotency_key: idempotencyKey,
    p_run: runPayload,
    p_results: resultsPayload,
    p_new_bugs: newBugPayloads,
    p_close_bug_ids: Array.from(bugsToCloseMap.keys()),
    p_increment_bug_ids: Array.from(bugsToIncrementMap.keys()),
    p_executed_by: executedBy,
  });

  if (rpcErr) {
    throw new Error(`Failed to ingest test run via RPC: ${rpcErr.message}`);
  }

  if (rpcResult?.deduplicated) {
    console.log(
      `Run already ingested (idempotent replay): ${rpcResult.run_id}. No duplicate rows or bug increments created.`
    );
    return;
  }

  const closedBugsCount = Number(rpcResult?.closed_bugs ?? 0);
  const incrementedBugsCount = Number(rpcResult?.incremented_bugs ?? 0);
  const upsertedNewBugs = Number(rpcResult?.upserted_new_bugs ?? newBugPayloads.length);
  const failedShotsNote = uploadedScreenshots.failedCount
    ? `, ${uploadedScreenshots.failedCount} screenshot upload(s) failed`
    : '';

  console.log(
    `Uploaded run ${rpcResult.run_id}: ${parsedTests.length} tests (${passed} passed, ${failed} failed, ${skipped} skipped, ${blocked} blocked, ${flaky} flaky, ${retestedPassedCount} Re-tested & Passed, ${closedBugsCount} bugs auto-closed, ${incrementedBugsCount} existing bugs incremented, ${upsertedNewBugs} new bugs upserted, ${uploadedScreenshots.size} screenshots uploaded, ${screenshotsSkippedForExisting} screenshots skipped${failedShotsNote}).`
  );
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
