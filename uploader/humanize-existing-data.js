'use strict';

/**
 * Re-runnable backfill script to align existing Supabase records with the
 * beginner-friendly 10-field QC Hub schema:
 *   TC ID, Project, Module, Scenario, Type of Test, Priority,
 *   Preconditions, Test Steps, Expected Result, and plain-English Actual Result
 *   (and scrubs raw technical error logs from `error_message` / `actual_result`).
 *
 * Usage (after running the SQL migration):
 *   node uploader/humanize-existing-data.js --project-dir=../LBSCS
 *   node uploader/humanize-existing-data.js --project-dir=../site-manager
 */

const {
  chunkArray,
  createServiceClient,
  parseCliArgs,
  resolveRuntimeContext,
  sanitizeLog,
} = require('./config');
const {
  cleanTestTitleToExpected,
  humanizePlaywrightFailure,
  sanitizeForBeginner,
} = require('./humanize-qa');
const {
  loadProjectSpecMetadata,
  lookupSpecMetadata,
  normalizePriority,
} = require('./spec-metadata');

async function main() {
  const cliArgs = parseCliArgs();
  const { projectDir, projectConfig } = resolveRuntimeContext(cliArgs);
  const specMetaIndex = loadProjectSpecMetadata(projectDir);
  const supabase = createServiceClient();

  const { data: project, error: pErr } = await supabase
    .from('projects')
    .select('id, name')
    .eq('slug', projectConfig.projectSlug)
    .single();
  if (pErr || !project) throw new Error(`Project not found: ${projectConfig.projectSlug}`);

  // 1. Backfill test_cases with all 9 canonical fields from @testcase spec metadata
  let updatedCases = 0;
  let from = 0;
  const pageSize = 500;
  while (true) {
    const { data: rows, error } = await supabase
      .from('test_cases')
      .select('id, test_code, title, category, priority, scenario, test_type, preconditions, test_steps, expected_result')
      .eq('project_id', project.id)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Failed reading test_cases: ${error.message}`);
    if (!rows || rows.length === 0) break;

    for (const batch of chunkArray(rows, 50)) {
      await Promise.all(
        batch.map((r) => {
          const meta = lookupSpecMetadata(specMetaIndex, { testCode: r.test_code, title: r.title });
          const scenario = meta?.scenario || r.scenario || cleanTestTitleToExpected(r.title).replace(/\.$/, '');
          const testType = meta?.testType || r.test_type || r.category || 'Functional';
          const priority = normalizePriority(meta?.priority || r.priority || 'Medium');
          const preconditions =
            meta?.preconditions ||
            r.preconditions ||
            `User is signed in to ${project.name} and navigates to the target screen.`;
          const testSteps =
            meta?.testSteps ||
            r.test_steps ||
            `1. Open ${project.name}.\n2. Execute "${scenario}".\n3. Verify the screen outcome.`;
          const expectedResult = meta?.expectedResult || r.expected_result || cleanTestTitleToExpected(r.title);

          return supabase
            .from('test_cases')
            .update({
              scenario,
              test_type: testType,
              priority,
              preconditions,
              test_steps: testSteps,
              expected_result: expectedResult,
            })
            .eq('id', r.id);
        })
      );
      updatedCases += batch.length;
    }

    if (rows.length < pageSize) break;
    from += pageSize;
  }

  // 2. Backfill test_results with all 10 fields + plain-English actual_result (scrub raw stack traces)
  let updatedResults = 0;
  from = 0;
  while (true) {
    const { data: rows, error } = await supabase
      .from('test_results')
      .select('id, test_code, title, status, expected_result, actual_result, error_message, annotations, module:modules(name)')
      .eq('project_id', project.id)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`Failed reading test_results: ${error.message}`);
    if (!rows || rows.length === 0) break;

    for (const batch of chunkArray(rows, 50)) {
      await Promise.all(
        batch.map((r) => {
          const meta = lookupSpecMetadata(specMetaIndex, { testCode: r.test_code, title: r.title });
          const modName = meta?.module || r.module?.name || project.name;
          const scenario = meta?.scenario || cleanTestTitleToExpected(r.title).replace(/\.$/, '');
          const testType = meta?.testType || 'Functional';
          const priority = normalizePriority(meta?.priority || 'Medium');
          const preconditions =
            meta?.preconditions || `User is signed in to ${project.name} with access to ${modName}.`;
          const testSteps =
            meta?.testSteps || `1. Open ${modName}.\n2. Perform "${scenario}".\n3. Check the screen result.`;
          const expectedResult = meta?.expectedResult || r.expected_result || cleanTestTitleToExpected(r.title);
          const annNote = Array.isArray(r.annotations)
            ? r.annotations
                .filter((a) => /bug|defect|known/i.test(String(a?.type || '')) && (a?.description || a?.type))
                .map((a) => sanitizeForBeginner(a.description || a.type))
                .join(' | ')
            : '';
          const friendly = humanizePlaywrightFailure({
            title: r.title,
            errorMessage: r.error_message || r.actual_result || '',
            moduleName: modName,
            status: r.status,
            expectedResult,
            annotationNote: annNote,
          });

          return supabase
            .from('test_results')
            .update({
              scenario,
              test_type: testType,
              priority,
              preconditions,
              test_steps: testSteps,
              expected_result: expectedResult,
              actual_result: friendly.actualResult,
              error_message: r.status === 'passed' ? '' : friendly.actualResult,
            })
            .eq('id', r.id);
        })
      );
      updatedResults += batch.length;
    }

    if (rows.length < pageSize) break;
    from += pageSize;
  }

  // 3. Backfill bugs with all 10 fields and beginner-friendly actual_result
  const { data: bugs, error: bErr } = await supabase
    .from('bugs')
    .select('id, bug_key, tc_id, title, category, severity, priority, scenario, test_type, preconditions, test_steps, expected_result, actual_result, description, repro_steps, module:modules!bugs_module_id_fkey(name)')
    .eq('project_id', project.id);
  if (bErr) throw new Error(`Failed reading bugs: ${bErr.message}`);

  let updatedBugs = 0;
  for (const b of bugs || []) {
    const extractedCode =
      b.tc_id ||
      b.bug_key.replace(/^(?:ANN|RUN)-/i, '') ||
      b.bug_key;
    const meta = lookupSpecMetadata(specMetaIndex, { testCode: extractedCode, title: b.title });
    const modName = meta?.module || b.module?.name || project.name;

    const rawDesc = String(b.description || '');
    const whatMatch = rawDesc.match(/^What is happening:\s*([\s\S]+)$/im);
    const rawActual = b.actual_result || (whatMatch ? whatMatch[1].trim() : rawDesc);

    const h = humanizePlaywrightFailure({
      title: meta?.scenario || b.title,
      errorMessage: rawActual,
      moduleName: modName,
      expectedResult: meta?.expectedResult || b.expected_result || '',
    });

    const cleanActual =
      /AssertionError|expect\(|locator\(|Call log:|Timeout \d+ms|at\s+[A-Za-z]:\\/i.test(rawActual)
        ? h.actualResult
        : sanitizeForBeginner(rawActual) || h.actualResult;

    const scenario = meta?.scenario || b.scenario || cleanTestTitleToExpected(b.title).replace(/\.$/, '');
    const priority = normalizePriority(meta?.priority || b.priority || b.severity || 'Medium');
    const testType = meta?.testType || b.test_type || b.category || 'Functional';
    const preconditions =
      meta?.preconditions || b.preconditions || `User is signed in to ${project.name} on ${modName}.`;
    const testSteps =
      meta?.testSteps ||
      b.test_steps ||
      `1. Open ${modName} in ${project.name}.\n2. Reproduce "${scenario}".\n3. Observe the screen behavior.`;
    const expectedResult = meta?.expectedResult || b.expected_result || h.whatIsExpected;

    const { error: uErr } = await supabase
      .from('bugs')
      .update({
        tc_id: meta?.tcId || extractedCode,
        scenario,
        test_type: testType,
        priority,
        preconditions,
        test_steps: testSteps,
        expected_result: expectedResult,
        actual_result: cleanActual,
        description: `Where: ${modName}\nWhat is happening: ${cleanActual}`,
        repro_steps: `Expected: ${expectedResult}\nWhat to do: ${h.whatToDo}`,
      })
      .eq('id', b.id);
    if (!uErr) updatedBugs += 1;
  }

  console.log(
    `Backfill complete for ${project.name}: updated ${updatedCases} test_cases, ${updatedResults} test_results, and ${updatedBugs} bugs with all 10 beginner-friendly fields.`
  );
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
