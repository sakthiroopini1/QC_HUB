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
} = require('./config');
const { humanizeKnownBug } = require('./humanize-qa');
const { loadProjectSpecMetadata, lookupSpecMetadata, normalizePriority } = require('./spec-metadata');

function printHelp() {
  console.log(`
Usage: npm run bugs:seed -- [options]

Options:
  --project-dir=<path>   Target workspace containing qc-project.json (default: cwd)
  --file=<path>          Override known bugs markdown file
  --dry-run              Parse bugs locally without writing to Supabase
  --help                 Show this help message
`);
}

function inferSeverity(title, desc) {
  const text = `${title} ${desc}`.toLowerCase();
  if (/critical|crash|data loss|security|cannot save|blocks save|resets to/.test(text)) return 'Critical';
  if (/negative|missing validation|missing|wrong|editable/.test(text)) return 'High';
  if (/typo|raw.*key|placeholder|label/.test(text)) return 'Low';
  return 'Medium';
}

function parseKnownBugsMarkdown(markdown) {
  const lines = markdown.split(/\r?\n/);
  let currentSection = 'General';
  const bugs = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    // Format B: Markdown Table (| ID | Type / Severity | Module | Screen | Details | Test / Source |)
    if (line.trim().startsWith('|')) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim());
      if (cells.length >= 5) {
        const rawId = cells[0].replace(/\*\*/g, '').trim();
        if (
          rawId &&
          !/^ID$/i.test(rawId) &&
          !/^[-:]+$/.test(rawId)
        ) {
          const rawTypeSev = cells[1].replace(/\*\*/g, '').trim();
          const rawModule = cells[2].replace(/\*\*/g, '').trim();
          const rawScreen = cells[3].replace(/\*\*/g, '').replace(/\s*\(`[^`]+`\)/g, '').trim();
          const rawDetails = cells[4].replace(/\*\*/g, '').trim();
          const rawSource = (cells[5] || '').replace(/\*\*/g, '').trim();
          const tcMatch = `${rawId} ${rawSource} ${rawDetails}`.match(/\b([A-Z]{2,10}[-_][A-Z0-9._-]+)\b/);
          const extractedTcId = tcMatch ? tcMatch[1] : rawId;

          const sevMatch = rawTypeSev.match(/\b(Critical|High|Medium|Low)\b/i);
          const severity = sevMatch
            ? sevMatch[1].charAt(0).toUpperCase() + sevMatch[1].slice(1).toLowerCase()
            : inferSeverity(rawScreen, rawDetails);

          const topModule = rawModule.split('/')[0].trim();
          const titleColonIdx = rawDetails.indexOf(':');
          const shortHeadline =
            titleColonIdx > 0 && titleColonIdx < 60
              ? `${rawScreen} — ${rawDetails.slice(0, titleColonIdx).trim()}`
              : rawId === 'BUG-WEB-01'
              ? `${rawScreen} — Project Name not pre-filled from Quick Create`
              : `${rawScreen} — ${rawDetails.split('.')[0].slice(0, 80).trim()}`;

          const humanized = humanizeKnownBug({
            title: shortHeadline,
            description: rawDetails,
            section: topModule,
            area: rawScreen || rawModule,
          });

          const testType = /UI Bug/i.test(rawTypeSev)
            ? 'UI Regression'
            : /Spec/i.test(rawTypeSev)
            ? 'Functional / Spec'
            : 'Functional / Validation';

          bugs.push({
            bug_key: rawId,
            tc_id: extractedTcId,
            area: rawScreen || rawModule,
            section: topModule,
            category: /UI Bug/i.test(rawTypeSev)
              ? 'UI / Visual'
              : /Spec/i.test(rawTypeSev)
              ? 'Spec Note'
              : 'System Bug',
            test_type: testType,
            title: humanized.title,
            scenario: humanized.title,
            preconditions: humanized.preconditions,
            test_steps: humanized.testSteps,
            expected_result: humanized.whatIsExpected,
            actual_result: humanized.actualResult,
            description: humanized.formattedDescription,
            repro_steps: humanized.formattedReproSteps,
            severity,
            priority: severity,
          });
          continue;
        }
      }
    }

    const headingMatch = line.match(/^##\s+(.+)$/);
    if (headingMatch) {
      currentSection = headingMatch[1].replace(/\s*Module\s*$/i, '').trim();
      continue;
    }

    // Format A: Numbered list (1. **Module — Title**: Description)
    const itemMatch = line.match(/^(\d+)\.\s+\*\*(.+?)\*\*:\s*(.*)$/);
    if (itemMatch) {
      const num = itemMatch[1].padStart(3, '0');
      const rawTitle = itemMatch[2].trim();
      let description = itemMatch[3].trim();

      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) {
        i += 1;
        description = `${description ? `${description}\n` : ''}${lines[i].trim().replace(/^-\s+/, '')}`;
      }

      const dashParts = rawTitle.split(/\s+[—-]\s+/);
      const area = dashParts.length > 1 ? dashParts[0].trim() : currentSection;
      const humanized = humanizeKnownBug({
        title: rawTitle,
        description,
        section: currentSection,
        area,
      });

      const inferredSev = inferSeverity(rawTitle, description);
      const tcMatch = `${rawTitle} ${description}`.match(/\b([A-Z]{2,10}[-_][A-Z0-9._-]+)\b/);
      bugs.push({
        bug_key: `KB-${num}`,
        tc_id: tcMatch ? tcMatch[1] : `KB-${num}`,
        area,
        section: currentSection,
        category: 'Known Defect',
        test_type: /negative|invalid|empty|zero|validation|required/i.test(`${rawTitle} ${description}`)
          ? 'Negative / Validation'
          : /typo|label|header|placeholder|ui/i.test(`${rawTitle} ${description}`)
          ? 'UI / Visual'
          : 'Functional',
        title: humanized.title,
        scenario: humanized.title,
        preconditions: humanized.preconditions,
        test_steps: humanized.testSteps,
        expected_result: humanized.whatIsExpected,
        actual_result: humanized.actualResult,
        description: humanized.formattedDescription,
        repro_steps: humanized.formattedReproSteps,
        severity: inferredSev,
        priority: inferredSev,
      });
    }
  }

  return bugs;
}

/**
 * Matches a bug's area/title to the closest uploaded screen screenshot from audit_screen_results
 * or test_results so developers immediately see a real screenshot in the Bug Inspect modal.
 */
function matchScreenshotForBug(bug, auditScreens = [], testResultShots = []) {
  const needle = `${bug.area} ${bug.title}`.toLowerCase();

  // Direct screen name matches (longest match first for specificity e.g. "Products Add" over "Products")
  const sortedScreens = [...auditScreens].sort(
    (a, b) => (b.screen_name || '').length - (a.screen_name || '').length
  );
  for (const sc of sortedScreens) {
    const name = (sc.screen_name || '').toLowerCase();
    if (name && needle.includes(name) && sc.screenshot_path) {
      return { screenId: sc.screen_id || null, screenshotPath: sc.screenshot_path };
    }
  }

  // Fallback partial token match against audit screens
  const areaTokens = bug.area
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['add', 'edit', 'list', 'view', 'cross', 'screen'].includes(w));

  for (const sc of sortedScreens) {
    const name = (sc.screen_name || '').toLowerCase();
    if (sc.screenshot_path && areaTokens.some((tok) => name.includes(tok))) {
      return { screenId: sc.screen_id || null, screenshotPath: sc.screenshot_path };
    }
  }

  // Fallback match against failed test screenshots by keyword (e.g., Bank & Cash tests)
  const keywords = `${bug.area} ${bug.title}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);

  for (const tr of testResultShots) {
    const hay = `${tr.test_code || ''} ${tr.title || ''}`.toLowerCase();
    if (tr.screenshot_path && keywords.some((k) => hay.includes(k))) {
      return { screenId: tr.screen_id || null, screenshotPath: tr.screenshot_path };
    }
  }

  // Cross-screen Product & Service fallback -> Products Add screen if available
  const productsAdd = auditScreens.find((s) => /products add/i.test(s.screen_name || '') && s.screenshot_path);
  if (productsAdd && /cross-screen|product/i.test(needle)) {
    return { screenId: productsAdd.screen_id || null, screenshotPath: productsAdd.screenshot_path };
  }

  return { screenId: null, screenshotPath: null };
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const { projectDir, projectConfig, runtimeMeta } = resolveRuntimeContext(cliArgs);
  const bugsPath = path.resolve(
    projectDir,
    cliArgs.file || projectConfig.knownBugsFile || 'docs/testcases/known_bugs.md'
  );

  if (!fs.existsSync(bugsPath)) {
    throw new Error(`Known bugs file not found: ${bugsPath}`);
  }

  const parsed = parseKnownBugsMarkdown(fs.readFileSync(bugsPath, 'utf8'));
  const specMetaIndex = loadProjectSpecMetadata(projectDir);
  if (cliArgs['dry-run']) {
    console.log(`[DRY RUN] Parsed ${parsed.length} beginner-friendly bugs from ${path.basename(bugsPath)}.`);
    for (const b of parsed.slice(0, 3)) {
      const meta = lookupSpecMetadata(specMetaIndex, { testCode: b.tc_id, title: b.title });
      console.log(`  - ${b.bug_key} (TC: ${meta?.tcId || b.tc_id}) [${b.priority}] [${meta?.testType || b.test_type}]: ${b.title}`);
      console.log(`    Expected: ${meta?.expectedResult || b.expected_result}`);
      console.log(`    Actual:   ${b.actual_result}`);
    }
    return;
  }

  const supabase = createServiceClient();
  const reportedBy = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
  const { project, moduleMap, release } = await ensureProjectContext(supabase, projectConfig, runtimeMeta);

  // Load uploaded audit screenshots and test failure screenshots to attach visual evidence
  const [{ data: auditScreens }, { data: testResultShots }] = await Promise.all([
    supabase
      .from('audit_screen_results')
      .select('screen_id, screen_name, screenshot_path')
      .eq('project_id', project.id)
      .not('screenshot_path', 'is', null)
      .limit(200),
    supabase
      .from('test_results')
      .select('screen_id, test_code, title, screenshot_path')
      .eq('project_id', project.id)
      .not('screenshot_path', 'is', null)
      .limit(200),
  ]);

  let matchedShots = 0;
  const payload = parsed.map((b) => {
    const sectionSlug = slugify(b.section);
    const areaSlug = slugify(b.area);
    const prefixedSectionSlug = projectConfig.modulePrefix
      ? slugify(`${projectConfig.modulePrefix}${b.section}`)
      : sectionSlug;
    const moduleId =
      moduleMap.get(b.section.toLowerCase()) ||
      moduleMap.get(prefixedSectionSlug) ||
      moduleMap.get(sectionSlug) ||
      moduleMap.get(areaSlug) ||
      (/bank|account|expense|journal|debit|credit|coa/i.test(`${b.section} ${b.area}`)
        ? moduleMap.get('bank-cash') || moduleMap.get('bank & cash')
        : moduleMap.get('product-service') || moduleMap.get('product & service')) ||
      null;

    const match = matchScreenshotForBug(b, auditScreens || [], testResultShots || []);
    if (match.screenshotPath) matchedShots += 1;
    const specMeta = lookupSpecMetadata(specMetaIndex, { testCode: b.tc_id, title: b.title });
    const priority = normalizePriority(specMeta?.priority || b.priority || b.severity);

    return {
      project_id: project.id,
      module_id: moduleId,
      screen_id: match.screenId,
      release_found_id: release.id,
      bug_key: b.bug_key,
      tc_id: specMeta?.tcId || b.tc_id || b.bug_key,
      category: b.category || 'Known Defect',
      test_type: specMeta?.testType || b.test_type || 'Functional',
      priority,
      severity: b.severity,
      title: b.title,
      scenario: specMeta?.scenario || b.scenario || b.title,
      preconditions: specMeta?.preconditions || b.preconditions,
      test_steps: specMeta?.testSteps || b.test_steps,
      expected_result: specMeta?.expectedResult || b.expected_result,
      actual_result: b.actual_result,
      description: b.description,
      repro_steps: b.repro_steps,
      staging_url: runtimeMeta.stagingUrl,
      git_branch: runtimeMeta.gitBranch,
      build_version: runtimeMeta.buildVersion,
      status: 'Open',
      source: 'known_bugs_md',
      screenshot_paths: match.screenshotPath ? [match.screenshotPath] : [],
      reported_by: reportedBy,
    };
  });

  for (const batch of chunkArray(payload, 100)) {
    const { error } = await supabase
      .from('bugs')
      .upsert(batch, { onConflict: 'project_id,bug_key' });
    if (error) throw new Error(`Failed to upsert known bugs: ${error.message}`);
  }

  console.log(
    `Seeded ${payload.length} plain-English known bugs for ${project.name} (${matchedShots} linked with screenshots).`
  );
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
