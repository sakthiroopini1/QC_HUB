import { formatDurationMs, formatShortDate } from './security.js';
import {
  cleanTestTitle,
  humanizeFailureForUi,
  softenTechnicalJargon,
} from './humanizeQa.js';

export const TRIAGE_GROUPS = [
  'Check First (High Impact)',
  'Needs Developer Fix',
  'Test Needs Update',
  'Confirm Expected Rule',
  'Known Issue (Already Noted)',
];

export function hasBugAnnotation(annotations) {
  if (!Array.isArray(annotations) || annotations.length === 0) return false;
  return annotations.some((a) => {
    const type = String(a?.type || '');
    const desc = String(a?.description || '');
    return /bug|defect|known|issue/i.test(type) || /bug|defect|known/i.test(desc);
  });
}

export function extractAnnotationSummary(annotations) {
  if (!Array.isArray(annotations) || annotations.length === 0) return '';
  return annotations
    .filter((a) => a?.description || a?.type)
    .map((a) => softenTechnicalJargon(a?.description || a?.type || ''))
    .filter(Boolean)
    .join(' · ');
}

export function inferTriageGroup(row) {
  const isFailure = row.status === 'failed' || row.status === 'blocked';
  if (!isFailure) {
    return 'Known Issue (Already Noted)';
  }

  const err = String(row.error_message || '').toLowerCase();
  const title = String(row.title || '').toLowerCase();
  const combined = `${title} ${err}`;

  if (
    /timeout|timed out|locator\.|strict mode violation|waiting for|not found|is not visible|undefined|cannot read properties|no usable|failed to appear|detached/i.test(
      err
    )
  ) {
    return 'Test Needs Update';
  }

  if (
    row.is_regression ||
    /stock|balance|invoice|payment|total|tax|round|delete|remaining qty|api 500|capped/i.test(
      combined
    )
  ) {
    return 'Check First (High Impact)';
  }

  if (
    /read-only|readonly|future date|past date|disabled|ascending|grouping|locale|precision|decimal|esc|outside click|only row|editable/i.test(
      combined
    )
  ) {
    return 'Confirm Expected Rule';
  }

  return 'Needs Developer Fix';
}

function computePercentile(sortedNums, p) {
  if (!sortedNums.length) return null;
  const idx = Math.min(sortedNums.length - 1, Math.ceil((p / 100) * sortedNums.length) - 1);
  return sortedNums[Math.max(0, idx)];
}

export function buildRunReviewModel({
  run,
  allLiteResults = [],
  caseResults = [],
  modulesMap = new Map(),
  auditRun = null,
  auditScreens = [],
}) {
  if (!run) return null;

  const custom = run.review_summary && typeof run.review_summary === 'object' ? run.review_summary : {};
  const total = Number(run.total_tests) || allLiteResults.length || 0;
  const passed = Number(run.passed) || 0;
  const failed = Number(run.failed) || 0;
  const skipped = Number(run.skipped) || 0;
  const blocked = Number(run.blocked) || 0;
  const executed = Math.max(0, total - skipped - blocked);
  const passRatePct = executed > 0 ? ((passed / executed) * 100).toFixed(1) : '0.0';

  const durationMs = Number(run.duration_ms) || 0;
  const durationText =
    durationMs >= 3600000
      ? `${(durationMs / 3600000).toFixed(1)} hours`
      : formatDurationMs(durationMs);

  // 1. Module breakdown across ALL results in the run
  const modStatsMap = new Map();
  const sourceForCounts = allLiteResults.length > 0 ? allLiteResults : caseResults;
  let totalFailedWithAnn = 0;
  let totalFailedWithoutAnn = 0;
  let totalExtraAnn = 0;

  for (const r of sourceForCounts) {
    const modName = modulesMap.get(r.module_id) || 'General';
    const cur = modStatsMap.get(modName) || {
      module: modName,
      total: 0,
      failed: 0,
      failedWithAnn: 0,
      failedWithoutAnn: 0,
      extraAnn: 0,
    };
    cur.total += 1;
    const isFail = r.status === 'failed' || r.status === 'blocked';
    const hasAnn = hasBugAnnotation(r.annotations);
    if (isFail) {
      cur.failed += 1;
      if (hasAnn) {
        cur.failedWithAnn += 1;
        totalFailedWithAnn += 1;
      } else {
        cur.failedWithoutAnn += 1;
        totalFailedWithoutAnn += 1;
      }
    } else if (hasAnn) {
      cur.extraAnn += 1;
      totalExtraAnn += 1;
    }
    modStatsMap.set(modName, cur);
  }

  const moduleRows = Array.from(modStatsMap.values()).sort(
    (a, b) => b.failed - a.failed || b.total - a.total
  );
  const maxModFailed = Math.max(1, ...moduleRows.map((m) => m.failed));
  const moduleBreakdown = moduleRows.map((m) => ({
    ...m,
    failPct: m.failed > 0 ? m.failed / maxModFailed : 0,
  }));

  // 2. Plain-English Case Review entries (Failed + Blocked + Annotated)
  const groupOrder = new Map(TRIAGE_GROUPS.map((g, i) => [g, i]));
  const cases = caseResults
    .map((r, index) => {
      const isFail = r.status === 'failed' || r.status === 'blocked';
      const hasAnn = hasBugAnnotation(r.annotations);
      const kind = isFail ? (hasAnn ? 'both' : 'triage') : 'extra';
      const group = inferTriageGroup(r);
      const modName = modulesMap.get(r.module_id) || 'General';
      const annSummary = extractAnnotationSummary(r.annotations);

      const tc = r.test_case || {};
      const scenario = (r.scenario || '').trim() || (tc.scenario || '').trim() || cleanTestTitle(r.title || r.test_code);
      const testType = (r.test_type || '').trim() || (tc.test_type || '').trim() || 'Functional';
      const priority = r.priority || tc.priority || (group === 'Check First (High Impact)' || r.is_regression ? 'High' : 'Medium');
      const preconditions =
        (r.preconditions || '').trim() ||
        (tc.preconditions || '').trim() ||
        `User is signed in to ${run.project?.name || 'the app'} and navigates to ${modName}.`;
      const testSteps =
        (r.test_steps || '').trim() ||
        (tc.test_steps || '').trim() ||
        `1. Open ${modName}.\n2. Follow the workflow for "${scenario}".\n3. Verify the screen behavior.`;
      const expectedText = (r.expected_result || '').trim() || (tc.expected_result || '').trim();

      const friendly = humanizeFailureForUi({
        title: r.title,
        errorMessage: r.error_message,
        actualResult: r.actual_result,
        moduleName: modName,
        expectedResult: expectedText,
        status: r.status,
      });

      const actualResult = isFail
        ? annSummary && !friendly.whatHappened.includes(annSummary)
          ? `${friendly.whatHappened} Note: ${annSummary}`
          : friendly.whatHappened
        : annSummary || friendly.whatHappened;

      const sourceLabel =
        kind === 'both'
          ? 'Already Noted Issue'
          : kind === 'triage'
          ? r.failure_classification === 'Existing Known Issue'
            ? 'Repeat Failure'
            : 'Needs Review'
          : 'Passed (Note Attached)';

      return {
        id: r.id,
        rowIndex: index + 1,
        projectName: run.project?.name || 'Project',
        moduleName: modName,
        testCode: r.test_code || `CHK-${index + 1}`,
        title: scenario,
        scenario,
        testType,
        priority,
        preconditions,
        testSteps,
        status: r.status,
        kind,
        group,
        classification: r.failure_classification,
        isRegression: Boolean(r.is_regression),
        isFlaky: Boolean(r.is_flaky),
        sourceLabel,
        expectedResult: friendly.expected,
        actualResult,
        whatHappened: actualResult,
        whatToDo: friendly.whatToDo,
        detailText: `${actualResult} Next step: ${friendly.whatToDo}`,
        specFile: tc.spec_file || '',
        screenshotPath: r.screenshot_path || null,
        rawRow: r,
      };
    })
    .sort((a, b) => {
      const ga = groupOrder.get(a.group) ?? 99;
      const gb = groupOrder.get(b.group) ?? 99;
      if (ga !== gb) return ga - gb;
      if (a.isRegression !== b.isRegression) return a.isRegression ? -1 : 1;
      return a.moduleName.localeCompare(b.moduleName);
    });

  const groupCounts = TRIAGE_GROUPS.reduce((acc, g) => {
    acc[g] = cases.filter((c) => c.group === g).length;
    return acc;
  }, {});

  // 3. Top 3 Priority Cards (plain English)
  const autoPriorities = cases
    .filter((c) => c.kind !== 'extra')
    .slice(0, 3)
    .map((c) => ({
      kicker: `${c.moduleName} · ${c.testCode}`,
      title: c.title,
      body: c.whatHappened,
      action: c.whatToDo,
    }));

  const priorities =
    Array.isArray(custom.priorities) && custom.priorities.length > 0
      ? custom.priorities
      : autoPriorities;

  // 4. Screen Audit Section (plain-English speed & usability summary)
  let screenAudit = null;
  if (auditRun && auditScreens.length > 0) {
    const loadsSec = auditScreens
      .map((s) => Number(s.effective_full_load_ms ?? s.load_event_end_ms ?? 0) / 1000)
      .filter((v) => Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);

    const slowScreens = auditScreens.filter(
      (s) => Number(s.effective_full_load_ms ?? s.load_event_end_ms ?? 0) > 3000
    );
    const failedReqScreens = auditScreens.filter((s) => Number(s.failed_requests_count || 0) > 0);

    let totalUiFindings = 0;
    let criticalUiFindings = 0;
    let highUiFindings = 0;

    const normalizedScreens = auditScreens
      .map((s) => {
        const loadSec = Number(s.effective_full_load_ms ?? s.load_event_end_ms ?? 0) / 1000;
        const fcpSec = Number(s.fcp_ms ?? 0) / 1000;
        const defects = Array.isArray(s.defects) ? s.defects : [];
        const catCounts = new Map();
        let highOrCrit = 0;
        let hasCrit = false;

        for (const d of defects) {
          totalUiFindings += 1;
          const sev = String(d?.severity || '').toLowerCase();
          if (sev === 'critical') {
            criticalUiFindings += 1;
            highOrCrit += 1;
            hasCrit = true;
          } else if (sev === 'high') {
            highUiFindings += 1;
            highOrCrit += 1;
          }
          const cat = String(d?.category || 'General');
          catCounts.set(cat, (catCounts.get(cat) || 0) + 1);
        }

        const catSummary =
          catCounts.size > 0
            ? Array.from(catCounts.entries())
                .map(([cat, cnt]) => (cnt > 1 ? `${cat} × ${cnt}` : cat))
                .join(' · ')
            : 'Looks good';

        const perfFlags =
          Number(s.failed_requests_count || 0) +
          (s.horizontal_overflow ? 1 : 0) +
          Number(s.small_targets_count || 0);

        return {
          id: s.id,
          screenCode: s.screen_code,
          screenName: s.screen_name,
          moduleName: modulesMap.get(s.module_id) || 'General',
          loadSec,
          fcpSec,
          perfFlags,
          findingsCount: defects.length,
          highOrCritCount: highOrCrit,
          hasCriticalUi: hasCrit || Number(s.ux_score_pct ?? 100) < 70,
          isSlow: loadSec > 3,
          uxScorePct: s.ux_score_pct,
          catSummary,
        };
      })
      .sort((a, b) => b.loadSec - a.loadSec);

    screenAudit = {
      auditDate: formatShortDate(auditRun.executed_at),
      viewport: auditRun.viewport || 'Desktop (1440 × 900)',
      totalScreens: normalizedScreens.length,
      slowCount: slowScreens.length,
      medianLoadSec: (Number(auditRun.median_load_ms || 0) / 1000).toFixed(2),
      p95LoadSec: (computePercentile(loadsSec, 95) || 0).toFixed(2),
      slowestScreen: normalizedScreens[0] || null,
      failedReqScreensCount: failedReqScreens.length,
      avgUxScore: auditRun.avg_ux_score ?? '—',
      totalUiFindings,
      criticalUiFindings,
      highUiFindings,
      screens: normalizedScreens,
    };
  }

  // 5. Plain-English QA Action Plan
  const defaultChecklist = [];
  if (groupCounts['Check First (High Impact)'] > 0) {
    defaultChecklist.push({
      title: 'Fix high-impact business issues first.',
      body: `${groupCounts['Check First (High Impact)']} check(s) affect stock levels, invoice totals, balances, or deleting records. Developers should verify and fix these before release.`,
    });
  }
  if (groupCounts['Needs Developer Fix'] > 0) {
    defaultChecklist.push({
      title: 'Review form validation and screen behavior.',
      body: `${groupCounts['Needs Developer Fix']} check(s) showed unexpected screen or form behavior. Open each item below to see what happened, what was expected, and the attached screenshot.`,
    });
  }
  if (groupCounts['Test Needs Update'] > 0) {
    defaultChecklist.push({
      title: 'QC team: update automated test scripts.',
      body: `${groupCounts['Test Needs Update']} failure(s) were caused by slow loading, missing sample data, or changed buttons — not necessarily product bugs. QC should refresh those checks and re-run.`,
    });
  }
  if (groupCounts['Confirm Expected Rule'] > 0) {
    defaultChecklist.push({
      title: 'Confirm expected business rules with Product.',
      body: `${groupCounts['Confirm Expected Rule']} check(s) depend on policy decisions (such as date limits, read-only fields, or rounding). Confirm the intended rule before changing code.`,
    });
  }
  if (screenAudit && screenAudit.slowCount > 0) {
    defaultChecklist.push({
      title: 'Speed up the slowest screens.',
      body: `${screenAudit.slowCount} of ${screenAudit.totalScreens} screens took longer than 3 seconds to finish loading (slowest: ${screenAudit.slowestScreen?.screenName || '—'}).`,
    });
  }
  if (defaultChecklist.length === 0) {
    defaultChecklist.push({
      title: 'Ready for release review.',
      body: 'Every executed check passed in this run. You can proceed with Release Sign-Off on the Overview page.',
    });
  }

  const checklist =
    Array.isArray(custom.checklist) && custom.checklist.length > 0
      ? custom.checklist
      : defaultChecklist;

  const defaultSummary =
    failed > 0
      ? `Out of ${executed.toLocaleString()} checks run in ${durationText}, ${passed.toLocaleString()} passed (${passRatePct}%) and ${failed} need attention. Below is a plain-English breakdown showing which areas need developer fixes, which need product clarification, and which are just test-script updates.`
      : `All ${passed.toLocaleString()} checks passed (${passRatePct}%) in ${durationText} with no issues found.`;

  return {
    kicker: `${run.project?.name || 'QC Hub'}  /  ${run.environment || 'Beta'}  /  ${formatShortDate(run.executed_at)}`,
    headline: custom.headline || `${run.project?.name || 'Quality'} — Run Summary & Action Plan`,
    summary: custom.summary || defaultSummary,
    alertTitle: custom.alertTitle || '',
    alertBody: custom.alertBody || '',
    reconciliationNote:
      custom.reconciliationNote ||
      'Each failed check is grouped by what needs to happen next: high-impact items to check first, clear bugs for developers to fix, product rules to confirm, or test scripts that QC needs to update.',
    metrics: {
      total,
      passed,
      failed,
      skipped,
      blocked,
      executed,
      passRatePct,
      durationText,
      newBugs: Number(run.new_bugs_count) || 0,
      existingIssues: Number(run.existing_issues_count) || 0,
    },
    totals: {
      failedWithAnn: totalFailedWithAnn,
      failedWithoutAnn: totalFailedWithoutAnn,
      extraAnn: totalExtraAnn,
      totalEntries: cases.length,
    },
    priorities,
    moduleBreakdown,
    cases,
    groupCounts,
    screenAudit,
    checklist,
    footerMeta: {
      project: run.project?.name || '—',
      environment: run.environment || '—',
      buildVersion: run.build_version || '—',
      gitBranch: run.git_branch || '—',
      stagingUrl: run.staging_url || '—',
      executedAt: formatShortDate(run.executed_at),
      runId: run.id,
    },
  };
}
