import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Download,
  FileDown,
  Image as ImageIcon,
  Eye,
  Send,
  Check,
  Pencil,
  X,
  ExternalLink,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { sanitizeExternalUrl, useDebounce } from '../lib/security';
import { useDedupedQuery, getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';
import CustomSelect from '../components/CustomSelect';
import { buildRunReviewModel, hasBugAnnotation, TRIAGE_GROUPS } from '../lib/runReviewBuilder';
import { generateStandaloneRunReviewHtml } from '../lib/exportRunReviewHtml';
import ScreenshotModal from '../components/ScreenshotModal';

function triageBadgeStyle(group) {
  switch (group) {
    case 'Check First (High Impact)':
      return 'bg-error-tint text-error border border-error/25';
    case 'Needs Developer Fix':
      return 'bg-primary-tint text-amber-900 border border-primary/50';
    case 'Test Needs Update':
      return 'bg-blue-50 text-info border border-blue-200';
    case 'Confirm Expected Rule':
      return 'bg-amber-50 text-amber-800 border border-amber-200';
    default:
      return 'bg-surface-variant text-on-surface-variant border border-outline';
  }
}

async function fetchAllLiteResults(runId) {
  const pageSize = 1000;
  let from = 0;
  const all = [];
  while (true) {
    const { data, error } = await supabase
      .from('test_results')
      .select('id, module_id, status, annotations')
      .eq('run_id', runId)
      .range(from, from + pageSize - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

export default function TestRunInspectionPage() {
  const { runId } = useParams();
  const { profile, role } = useAuth();
  const canEdit = role === 'admin' || role === 'qc_engineer';

  const [caseQuery, setCaseQuery] = useState('');
  const debouncedCaseQuery = useDebounce(caseQuery, 250);
  const [caseModule, setCaseModule] = useState('');
  const [caseAction, setCaseAction] = useState('');
  const [caseEvidence, setCaseEvidence] = useState('');

  const [screenQuery, setScreenQuery] = useState('');
  const debouncedScreenQuery = useDebounce(screenQuery, 250);
  const [screenFilter, setScreenFilter] = useState('');

  const [shotModal, setShotModal] = useState({ open: false, title: '', subtitle: '', path: null });
  const [promotedIds, setPromotedIds] = useState(() => new Set());
  const [promoteError, setPromoteError] = useState('');

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    headline: '',
    summary: '',
    alertTitle: '',
    alertBody: '',
    reconciliationNote: '',
    checklistText: '',
  });
  const [savingReview, setSavingReview] = useState(false);
  const [saveReviewError, setSaveReviewError] = useState('');

  const { data: bundle, loading, error, refetch } = useDedupedQuery(
    `run:review:${runId}`,
    async () => {
      let runData = null;
      const baseCols =
        'id, project_id, run_label, environment, staging_url, git_branch, build_version, total_tests, passed, failed, skipped, blocked, new_bugs_count, existing_issues_count, duration_ms, screenshot_path, notes, executed_at, project:projects(name)';

      const firstTry = await supabase
        .from('test_runs')
        .select(`${baseCols}, review_summary, retested_passed_count`)
        .eq('id', runId)
        .single();

      if (firstTry.error && /review_summary|retested_passed_count|column|schema cache/i.test(firstTry.error.message)) {
        const secondTry = await supabase
          .from('test_runs')
          .select(`${baseCols}, review_summary`)
          .eq('id', runId)
          .single();
        if (secondTry.error && /review_summary/i.test(secondTry.error.message)) {
          const fallback = await supabase
            .from('test_runs')
            .select(baseCols)
            .eq('id', runId)
            .single();
          if (fallback.error) throw fallback.error;
          runData = fallback.data;
        } else if (secondTry.error) {
          throw secondTry.error;
        } else {
          runData = secondTry.data;
        }
      } else if (firstTry.error) {
        throw firstTry.error;
      } else {
        runData = firstTry.data;
      }

      const extendedResultCols =
        'id, test_case_id, module_id, screen_id, test_code, title, scenario, test_type, priority, preconditions, test_steps, status, failure_classification, is_regression, is_flaky, expected_result, actual_result, error_message, screenshot_path, annotations, test_case:test_cases(scenario, test_type, priority, preconditions, test_steps, expected_result, spec_file)';
      const legacyResultCols =
        'id, test_case_id, module_id, screen_id, test_code, title, status, failure_classification, is_regression, is_flaky, expected_result, error_message, screenshot_path, annotations, test_case:test_cases(spec_file)';

      const fetchFailed = async () => {
        const res = await supabase
          .from('test_results')
          .select(extendedResultCols)
          .eq('run_id', runId)
          .in('status', ['failed', 'blocked'])
          .order('created_at', { ascending: true })
          .limit(500);
        if (res.error && /column|does not exist|schema cache/i.test(res.error.message)) {
          return supabase
            .from('test_results')
            .select(legacyResultCols)
            .eq('run_id', runId)
            .in('status', ['failed', 'blocked'])
            .order('created_at', { ascending: true })
            .limit(500);
        }
        return res;
      };

      const fetchAnnotated = async () => {
        const res = await supabase
          .from('test_results')
          .select(extendedResultCols)
          .eq('run_id', runId)
          .neq('annotations', '[]')
          .limit(500);
        if (res.error && /column|does not exist|schema cache/i.test(res.error.message)) {
          return supabase
            .from('test_results')
            .select(legacyResultCols)
            .eq('run_id', runId)
            .neq('annotations', '[]')
            .limit(500);
        }
        return res;
      };

      const [allLiteResults, modulesRes, failedRes, annotatedRes, auditRunRes] = await Promise.all([
        fetchAllLiteResults(runId),
        supabase.from('modules').select('id, name').eq('project_id', runData.project_id),
        fetchFailed(),
        fetchAnnotated(),
        supabase
          .from('audit_runs')
          .select(
            'id, viewport, cache_mode, total_screens, median_ttfb_ms, median_fcp_ms, median_load_ms, avg_ux_score, executed_at'
          )
          .eq('project_id', runData.project_id)
          .order('executed_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const caseMap = new Map();
      for (const row of failedRes.data || []) {
        if (!caseMap.has(row.id)) caseMap.set(row.id, row);
      }
      for (const row of annotatedRes.data || []) {
        if (!caseMap.has(row.id) && hasBugAnnotation(row.annotations)) {
          caseMap.set(row.id, row);
        }
      }

      let auditScreens = [];
      if (auditRunRes.data?.id) {
        const { data: scRows } = await supabase
          .from('audit_screen_results')
          .select(
            'id, module_id, screen_code, screen_name, fcp_ms, load_event_end_ms, effective_full_load_ms, failed_requests_count, horizontal_overflow, small_targets_count, ux_score_pct, defects'
          )
          .eq('audit_run_id', auditRunRes.data.id)
          .limit(500);
        auditScreens = scRows || [];
      }

      const modulesMap = new Map();
      for (const m of modulesRes.data || []) modulesMap.set(m.id, m.name);

      return {
        run: runData,
        allLiteResults,
        caseResults: Array.from(caseMap.values()),
        modulesMap,
        auditRun: auditRunRes.data || null,
        auditScreens,
      };
    },
    [runId]
  );

  const model = useMemo(() => (bundle ? buildRunReviewModel(bundle) : null), [bundle]);

  const caseModules = useMemo(() => {
    if (!model) return [];
    return Array.from(new Set(model.cases.map((c) => c.moduleName))).sort();
  }, [model]);

  const filteredCases = useMemo(() => {
    if (!model) return [];
    const q = debouncedCaseQuery.trim().toLowerCase();
    return model.cases.filter((c) => {
      if (caseModule && c.moduleName !== caseModule) return false;
      if (caseAction && c.group !== caseAction) return false;
      if (caseEvidence) {
        if (caseEvidence === 'failed' && c.kind === 'extra') return false;
        if (caseEvidence !== 'failed' && c.kind !== caseEvidence) return false;
      }
      if (!q) return true;
      const hay = `${c.moduleName} ${c.testCode} ${c.title} ${c.whatHappened} ${c.whatToDo}`.toLowerCase();
      return hay.includes(q);
    });
  }, [model, debouncedCaseQuery, caseModule, caseAction, caseEvidence]);

  const filteredScreens = useMemo(() => {
    if (!model?.screenAudit) return [];
    const q = debouncedScreenQuery.trim().toLowerCase();
    return model.screenAudit.screens.filter((s) => {
      if (screenFilter === 'slow' && !s.isSlow) return false;
      if (screenFilter === 'critical' && !s.hasCriticalUi) return false;
      if (!q) return true;
      const hay = `${s.screenName} ${s.moduleName} ${s.catSummary}`.toLowerCase();
      return hay.includes(q);
    });
  }, [model, debouncedScreenQuery, screenFilter]);

  function handleDownloadHtml() {
    if (!model) return;
    const html = generateStandaloneRunReviewHtml(model);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const slug = (model.footerMeta.project || 'quality-summary')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-quality-summary-${model.footerMeta.runId.slice(0, 8)}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function openEditModal() {
    if (!model) return;
    setEditForm({
      headline: model.headline,
      summary: model.summary,
      alertTitle: model.alertTitle,
      alertBody: model.alertBody,
      reconciliationNote: model.reconciliationNote,
      checklistText: model.checklist.map((i) => `${i.title} | ${i.body}`).join('\n'),
    });
    setSaveReviewError('');
    setEditModalOpen(true);
  }

  async function handleSaveReviewNotes(e) {
    e.preventDefault();
    if (!canEdit || !bundle?.run) return;
    setSavingReview(true);
    setSaveReviewError('');

    const checklist = editForm.checklistText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const idx = line.indexOf('|');
        if (idx === -1) return { title: line, body: '' };
        return { title: line.slice(0, idx).trim(), body: line.slice(idx + 1).trim() };
      });

    const payload = {
      headline: editForm.headline.trim(),
      summary: editForm.summary.trim(),
      alertTitle: editForm.alertTitle.trim(),
      alertBody: editForm.alertBody.trim(),
      reconciliationNote: editForm.reconciliationNote.trim(),
      checklist,
    };

    try {
      const { error: updErr } = await supabase
        .from('test_runs')
        .update({ review_summary: payload })
        .eq('id', bundle.run.id);
      if (updErr) throw updErr;
      setEditModalOpen(false);
      refetch();
    } catch (err) {
      if (/review_summary/i.test(err?.message || '')) {
        if (import.meta.env.DEV) console.error('[QC Hub Review Summary Column Missing]', err);
        setSaveReviewError(
          "Review notes aren't ready in the system yet. Please ask your admin to finish setup."
        );
      } else {
        setSaveReviewError(
          getFriendlyErrorMessage(err, "Couldn't save your review notes. Please try again.")
        );
      }
    } finally {
      setSavingReview(false);
    }
  }

  async function handlePromoteToBug(c) {
    if (!canEdit || !bundle?.run) return;
    setPromoteError('');
    const res = c.rawRow;
    const bugKey = `RUN-${c.testCode}`.slice(0, 48);

    const bugPriority = c.priority || (c.group === 'Check First (High Impact)' || res.is_regression ? 'High' : 'Medium');

    try {
      const { error: upErr } = await supabase.from('bugs').upsert(
        {
          project_id: bundle.run.project_id,
          module_id: res.module_id,
          screen_id: res.screen_id,
          test_case_id: res.test_case_id,
          test_result_id: res.id,
          bug_key: bugKey,
          tc_id: c.testCode,
          category: c.group || 'Functional',
          test_type: c.testType || 'Functional',
          priority: bugPriority,
          severity: bugPriority,
          title: c.scenario || c.title,
          scenario: c.scenario || c.title,
          preconditions: c.preconditions || '',
          test_steps: c.testSteps || '',
          expected_result: c.expectedResult || '',
          actual_result: c.actualResult || c.whatHappened || '',
          description: [
            `What happened: ${c.whatHappened || c.actualResult || 'The screen did not behave as expected.'}`,
            `Expected: ${c.expectedResult || 'The action should complete cleanly without errors.'}`,
            `Actual: ${c.actualResult || c.whatHappened || 'Issue observed during test run.'}`,
            res.error_message && res.error_message !== (c.actualResult || c.whatHappened)
              ? `\n--- Technical Details ---\n${res.error_message}`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
          repro_steps: `Expected: ${c.expectedResult}\nWhat to do: ${c.whatToDo}`,
          staging_url: bundle.run.staging_url || '',
          git_branch: bundle.run.git_branch || '',
          build_version: bundle.run.build_version || '',
          status: 'Open',
          source: 'test_run_inspection',
          screenshot_paths: res.screenshot_path ? [res.screenshot_path] : [],
          reported_by: profile?.id || null,
        },
        { onConflict: 'project_id,bug_key' }
      );
      if (upErr) throw upErr;
      setPromotedIds((prev) => new Set(prev).add(c.id));
    } catch (err) {
      setPromoteError(
        getFriendlyErrorMessage(err, "Couldn't create a bug from this failure. Please try again.")
      );
    }
  }

  if (loading) {
    return (
      <div className="bg-surface-container border border-outline rounded-2xl p-12 text-center text-sm text-muted">
        Preparing quality summary…
      </div>
    );
  }

  if (error || !model) {
    return (
      <div className="flex flex-col gap-4">
        <Link
          to="/test-runs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-on-surface"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Test Runs
        </Link>
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {error || 'Test run not found.'}
        </div>
      </div>
    );
  }

  const m = model.metrics;
  const t = model.totals;
  const safeStagingUrl = sanitizeExternalUrl(model.footerMeta.stagingUrl);

  return (
    <div className="max-w-[1160px] mx-auto flex flex-col gap-7 pb-10">
      {/* Top Breadcrumb + Export Actions */}
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/test-runs"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted hover:text-on-surface"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Test Runs
        </Link>

        <div className="flex flex-wrap items-center gap-2">
          {bundle?.run?.screenshot_path && (
            <button
              type="button"
              onClick={() =>
                setShotModal({
                  open: true,
                  title: model.headline,
                  subtitle: model.footerMeta.buildVersion,
                  path: bundle.run.screenshot_path,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-xs font-medium cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              Run Screenshot
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={openEditModal}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-xs font-medium cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit Summary Notes
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadHtml}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-xs font-semibold text-on-surface cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Download HTML
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5" />
            Download PDF
          </button>
        </div>
      </div>

      {/* Hero Header Card */}
      <header className="bg-surface-container border border-outline border-t-4 border-t-primary rounded-2xl p-6 sm:p-8 shadow-[0_1px_3px_rgba(17,24,39,0.04),0_4px_12px_rgba(17,24,39,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700">
            {model.kicker}
          </p>
          {Number(
            bundle?.run?.retested_passed_count ??
              bundle?.run?.review_summary?.retested_passed_count ??
              0
          ) > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-green-50 border border-green-200 text-xs font-semibold text-success tabular-nums">
              <span className="w-2 h-2 rounded-full bg-success inline-block" />
              Re-tested &amp; Passed:{' '}
              {Number(
                bundle?.run?.retested_passed_count ??
                  bundle?.run?.review_summary?.retested_passed_count ??
                  0
              )}
            </span>
          )}
        </div>
        <h1 className="font-headline text-3xl sm:text-4xl font-bold text-on-surface tracking-tight leading-tight mb-3">
          {model.headline}
        </h1>
        <p className="text-sm sm:text-[15px] text-on-surface-variant max-w-3xl leading-relaxed">
          {model.summary}
        </p>

        {/* 5-Column KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 mt-6 tabular-nums">
          <div className="border-t-2 border-outline pt-3">
            <span className="block font-headline text-2xl sm:text-3xl font-bold text-on-surface">
              {m.total.toLocaleString()}
            </span>
            <span className="text-xs text-muted">Total checks</span>
          </div>
          <div className="border-t-2 border-outline pt-3">
            <span className="block font-headline text-2xl sm:text-3xl font-bold text-success">
              {m.passed.toLocaleString()}
            </span>
            <span className="text-xs text-muted">Passed</span>
          </div>
          <div className="border-t-2 border-outline pt-3">
            <span className="block font-headline text-2xl sm:text-3xl font-bold text-error">
              {m.failed.toLocaleString()}
            </span>
            <span className="text-xs text-muted">Needs attention</span>
          </div>
          <div className="border-t-2 border-outline pt-3">
            <span className="block font-headline text-2xl sm:text-3xl font-bold text-on-surface">
              {m.skipped + m.blocked}
            </span>
            <span className="text-xs text-muted">Not run</span>
          </div>
          <div className="border-t-2 border-outline pt-3">
            <span className="block font-headline text-2xl sm:text-3xl font-bold text-on-surface">
              {m.passRatePct}%
            </span>
            <span className="text-xs text-muted">
              Pass rate ({m.executed.toLocaleString()} run)
            </span>
          </div>
        </div>
      </header>

      {/* Sticky Section Anchor Nav */}
      <nav
        aria-label="Summary Sections"
        className="no-print sticky top-0 z-10 -mx-2 px-4 bg-surface-container/95 backdrop-blur border border-outline rounded-xl shadow-xs"
      >
        <div className="flex items-center gap-6 overflow-x-auto whitespace-nowrap text-xs font-semibold">
          <a
            href="#review"
            className="py-3.5 text-on-surface-variant hover:text-on-surface border-b-2 border-transparent hover:border-primary transition-colors"
          >
            Top Priorities
          </a>
          <a
            href="#results"
            className="py-3.5 text-on-surface-variant hover:text-on-surface border-b-2 border-transparent hover:border-primary transition-colors"
          >
            Summary by Area
          </a>
          <a
            href="#cases"
            className="py-3.5 text-on-surface-variant hover:text-on-surface border-b-2 border-transparent hover:border-primary transition-colors"
          >
            Issue Details
          </a>
          {model.screenAudit && (
            <a
              href="#speed"
              className="py-3.5 text-on-surface-variant hover:text-on-surface border-b-2 border-transparent hover:border-primary transition-colors"
            >
              Screen Speed
            </a>
          )}
          <a
            href="#checks"
            className="py-3.5 text-on-surface-variant hover:text-on-surface border-b-2 border-transparent hover:border-primary transition-colors"
          >
            Action Plan
          </a>
        </div>
      </nav>

      {/* SECTION 01: Top Priorities */}
      <section id="review" className="scroll-mt-16 flex flex-col gap-4 print-break-inside-avoid">
        {(model.alertTitle || model.alertBody) && (
          <div className="border-l-4 border-error bg-error-tint rounded-r-xl px-5 py-4 text-sm text-red-950">
            <strong className="block text-base font-bold text-error mb-1">
              {model.alertTitle || 'Important Notice'}
            </strong>
            <p className="m-0 text-red-900">{model.alertBody}</p>
          </div>
        )}

        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700 mb-1">
            01 &nbsp; / &nbsp; Top Priorities
          </p>
          <h2 className="font-headline text-2xl font-bold text-on-surface">
            Start with these top issues
          </h2>
        </div>

        {model.priorities.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {model.priorities.map((p, idx) => (
              <article
                key={idx}
                className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-3"
              >
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700 mb-1.5">
                    {p.kicker}
                  </p>
                  <h3 className="font-headline text-base font-bold text-on-surface leading-snug mb-2">
                    {p.title}
                  </h3>
                  <p className="text-xs text-on-surface-variant leading-relaxed">{p.body}</p>
                </div>
                <p className="text-xs text-on-surface-variant border-t border-outline pt-2.5">
                  <strong className="text-on-surface">What to do:</strong> {p.action}
                </p>
              </article>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">No high-priority issues in this run.</p>
        )}
      </section>

      {/* SECTION 02: Summary by Area */}
      <section id="results" className="scroll-mt-16 flex flex-col gap-4 print-break-inside-avoid">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700 mb-1">
            02 &nbsp; / &nbsp; Summary by Area
          </p>
          <h2 className="font-headline text-2xl font-bold text-on-surface">
            Results across all modules
          </h2>
          <p className="text-sm text-on-surface-variant mt-1.5">
            <strong className="text-on-surface">{t.failedWithoutAnn}</strong> new items to review,{' '}
            <strong className="text-on-surface">{t.failedWithAnn}</strong> already-noted issues, and{' '}
            <strong className="text-on-surface">{t.extraAnn}</strong> passing checks that still have
            a tracking note attached.
          </p>
        </div>

        <div className="bg-surface-container border border-outline rounded-xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm tabular-nums">
              <thead>
                <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                  <th className="py-3 px-4">Area / Module</th>
                  <th className="py-3 px-4 text-right">Total checks</th>
                  <th className="py-3 px-4 text-right w-48">Failed</th>
                  <th className="py-3 px-4 text-right">Already noted</th>
                  <th className="py-3 px-4 text-right">New to review</th>
                  <th className="py-3 px-4 text-right">Passed with note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline">
                {model.moduleBreakdown.map((row) => (
                  <tr key={row.module} className="hover:bg-surface/60">
                    <th className="py-2.5 px-4 font-semibold text-on-surface">{row.module}</th>
                    <td className="py-2.5 px-4 text-right">{row.total.toLocaleString()}</td>
                    <td className="py-2.5 px-4 text-right">
                      {row.failed > 0 ? (
                        <div className="flex items-center justify-end gap-2.5">
                          <div className="w-24 h-2 bg-surface-variant rounded-full overflow-hidden">
                            <div
                              className="h-full bg-error rounded-full"
                              style={{ width: `${Math.max(6, Math.round(row.failPct * 100))}%` }}
                            />
                          </div>
                          <span className="font-bold text-error min-w-[24px]">{row.failed}</span>
                        </div>
                      ) : (
                        <span className="text-muted">0</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right">{row.failedWithAnn}</td>
                    <td className="py-2.5 px-4 text-right">{row.failedWithoutAnn}</td>
                    <td className="py-2.5 px-4 text-right">{row.extraAnn}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-surface-variant font-bold text-on-surface border-t border-outline">
                  <td className="py-3 px-4">Total</td>
                  <td className="py-3 px-4 text-right">{m.total.toLocaleString()}</td>
                  <td className="py-3 px-4 text-right text-error">{m.failed}</td>
                  <td className="py-3 px-4 text-right">{t.failedWithAnn}</td>
                  <td className="py-3 px-4 text-right">{t.failedWithoutAnn}</td>
                  <td className="py-3 px-4 text-right">{t.extraAnn}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        <details className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
          <summary className="font-semibold text-sm text-on-surface cursor-pointer">
            How these results are grouped
          </summary>
          <p className="mt-3 text-sm text-on-surface-variant leading-relaxed whitespace-pre-wrap">
            {model.reconciliationNote}
          </p>
        </details>
      </section>

      {/* SECTION 03: Issue-by-Issue Review */}
      <section id="cases" className="scroll-mt-16 flex flex-col gap-3">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700 mb-1">
            03 &nbsp; / &nbsp; Issue-by-Issue Review
          </p>
          <h2 className="font-headline text-2xl font-bold text-on-surface">
            What happened &amp; what to do next
          </h2>
          <p className="text-sm text-on-surface-variant mt-1">
            <strong className="text-on-surface">
              {model.groupCounts['Check First (High Impact)'] || 0}
            </strong>{' '}
            high-impact items, {model.groupCounts['Needs Developer Fix'] || 0} for developers to fix,{' '}
            {model.groupCounts['Test Needs Update'] || 0} test updates for QC,{' '}
            {model.groupCounts['Confirm Expected Rule'] || 0} product rules to confirm, and{' '}
            {model.groupCounts['Known Issue (Already Noted)'] || 0} already-noted items.
          </p>
        </div>

        {promoteError && (
          <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
            {promoteError}
          </div>
        )}

        {/* Filter Bar */}
        <div className="no-print flex flex-wrap items-center gap-2">
          <input
            type="search"
            value={caseQuery}
            onChange={(e) => setCaseQuery(e.target.value)}
            placeholder="Search screen, area, or description..."
            aria-label="Search issues"
            className="flex-1 min-w-[200px] px-3.5 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
          />
          <CustomSelect
            ariaLabel="Filter by area"
            value={caseModule}
            onChange={setCaseModule}
            options={[
              { value: '', label: 'All areas' },
              ...caseModules.map((mod) => ({ value: mod, label: mod })),
            ]}
            className="min-w-[150px]"
          />
          <CustomSelect
            ariaLabel="Filter by category"
            value={caseAction}
            onChange={setCaseAction}
            options={[
              { value: '', label: 'All categories' },
              ...TRIAGE_GROUPS.map((g) => ({ value: g, label: g })),
            ]}
            className="min-w-[175px]"
          />
          <CustomSelect
            ariaLabel="Filter by status"
            value={caseEvidence}
            onChange={setCaseEvidence}
            options={[
              { value: '', label: `All ${t.totalEntries} items` },
              { value: 'failed', label: `All ${m.failed} failed checks` },
              { value: 'triage', label: `${t.failedWithoutAnn} new to review` },
              { value: 'both', label: `${t.failedWithAnn} already noted` },
              { value: 'extra', label: `${t.extraAnn} passed with note` },
            ]}
            className="min-w-[175px]"
          />
          <button
            type="button"
            onClick={() => {
              setCaseQuery('');
              setCaseModule('');
              setCaseAction('');
              setCaseEvidence('');
            }}
            className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
          >
            Reset
          </button>
        </div>

        <p className="text-xs font-semibold text-on-surface">
          {filteredCases.length} of {model.cases.length} items
        </p>

        <div className="bg-surface-container border border-outline rounded-xl overflow-hidden shadow-xs">
          <div className="overflow-auto max-h-[70vh]">
            <table className="w-full text-left border-collapse text-sm">
              <thead className="sticky top-0 z-10">
                <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                  <th className="py-3 px-4 w-[18%]">Area &amp; ID</th>
                  <th className="py-3 px-4 w-[30%]">Screen &amp; Expected Behavior</th>
                  <th className="py-3 px-4 w-[41%]">What Happened &amp; Next Step</th>
                  <th className="no-print py-3 px-4 w-[11%] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline align-top">
                {filteredCases.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-muted">
                      No matching items. Reset filters to see all.
                    </td>
                  </tr>
                ) : (
                  filteredCases.map((c) => {
                    const isPromoted = promotedIds.has(c.id);
                    return (
                      <tr key={c.id} className="hover:bg-surface/60">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-on-surface">{c.moduleName}</div>
                          <div className="font-mono text-xs text-muted mt-0.5 break-all">
                            {c.testCode}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            <span className="px-1.5 py-0.5 rounded bg-surface-variant text-[10px] font-semibold text-on-surface-variant">
                              {c.testType}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-primary-tint text-[10px] font-semibold text-amber-900">
                              {c.priority}
                            </span>
                          </div>
                          <div className="text-[11px] text-muted mt-1">{c.sourceLabel}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-on-surface font-semibold">{c.scenario || c.title}</div>
                          {c.preconditions && (
                            <p className="text-xs text-muted mt-1 leading-relaxed">
                              <strong className="text-on-surface-variant">Preconditions:</strong>{' '}
                              {c.preconditions}
                            </p>
                          )}
                          {c.testSteps && (
                            <p className="text-xs text-muted mt-1 leading-relaxed whitespace-pre-line">
                              <strong className="text-on-surface-variant">Steps:</strong>{' '}
                              {c.testSteps}
                            </p>
                          )}
                          <p className="text-xs text-muted mt-1 leading-relaxed">
                            <strong className="text-on-surface-variant">Expected Result:</strong>{' '}
                            {c.expectedResult}
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold mb-1.5 ${triageBadgeStyle(
                              c.group
                            )}`}
                          >
                            {c.group}
                          </span>
                          <p className="text-xs text-on-surface leading-relaxed">
                            <strong>Actual Result:</strong> {c.actualResult || c.whatHappened}
                          </p>
                          <p className="text-xs text-on-surface-variant leading-relaxed mt-1">
                            <strong className="text-on-surface">What to do:</strong> {c.whatToDo}
                          </p>
                        </td>
                        <td className="no-print py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {c.screenshotPath && (
                              <button
                                type="button"
                                onClick={() =>
                                  setShotModal({
                                    open: true,
                                    title: c.title,
                                    subtitle: `${c.moduleName} · ${c.testCode}`,
                                    path: c.screenshotPath,
                                  })
                                }
                                title="View screen screenshot"
                                className="p-1.5 rounded-lg border border-outline hover:bg-surface-variant cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canEdit && c.kind !== 'extra' && (
                              <button
                                type="button"
                                disabled={isPromoted}
                                onClick={() => handlePromoteToBug(c)}
                                title={isPromoted ? 'Added to Bugs' : 'Send to Bugs list'}
                                className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer ${
                                  isPromoted
                                    ? 'bg-green-50 text-success border border-green-200'
                                    : 'bg-primary hover:bg-primary-hover text-on-primary'
                                }`}
                              >
                                {isPromoted ? (
                                  <Check className="w-3 h-3" />
                                ) : (
                                  <Send className="w-3 h-3" />
                                )}
                                {isPromoted ? 'Logged' : 'Log Bug'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* SECTION 04: Page Speed & Screen Health */}
      {model.screenAudit && (
        <section id="speed" className="scroll-mt-16 flex flex-col gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700 mb-1">
              04 &nbsp; / &nbsp; Page Speed &amp; Screen Health ({model.screenAudit.auditDate})
            </p>
            <h2 className="font-headline text-2xl font-bold text-on-surface">
              {model.screenAudit.slowCount} of {model.screenAudit.totalScreens} screens loaded
              slower than 3 seconds
            </h2>
            <p className="text-sm text-on-surface-variant mt-1">
              Typical screen load time was{' '}
              <strong className="text-on-surface">{model.screenAudit.medianLoadSec} s</strong>{' '}
              (slowest 5% took{' '}
              <strong className="text-on-surface">{model.screenAudit.p95LoadSec} s</strong>).
              {model.screenAudit.slowestScreen && (
                <>
                  {' '}
                  {model.screenAudit.slowestScreen.screenName} was slowest at{' '}
                  <strong className="text-on-surface">
                    {model.screenAudit.slowestScreen.loadSec.toFixed(2)} s
                  </strong>
                  .
                </>
              )}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 print-break-inside-avoid">
            <article className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
              <h3 className="font-headline text-base font-bold text-on-surface mb-1.5">
                {model.screenAudit.failedReqScreensCount} screens had broken image/data loads
              </h3>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                Missing images or background requests slowed down{' '}
                {model.screenAudit.failedReqScreensCount} of {model.screenAudit.totalScreens}{' '}
                screens. Fixing those paths improves speed immediately.
              </p>
            </article>
            <article className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
              <h3 className="font-headline text-base font-bold text-on-surface mb-1.5">
                Visual &amp; Usability Score: {model.screenAudit.avgUxScore}%
              </h3>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                Combined layout, spacing, text clarity, and accessibility score across all{' '}
                {model.screenAudit.totalScreens} screens.
              </p>
            </article>
            <article className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
              <h3 className="font-headline text-base font-bold text-on-surface mb-1.5">
                {model.screenAudit.totalUiFindings} visual &amp; usability notes
              </h3>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                Includes {model.screenAudit.criticalUiFindings} critical and{' '}
                {model.screenAudit.highUiFindings} high-priority visual improvements.
              </p>
            </article>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={screenQuery}
              onChange={(e) => setScreenQuery(e.target.value)}
              placeholder="Search screen, area, or category..."
              aria-label="Find screen"
              className="flex-1 min-w-[200px] px-3.5 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
            />
            <CustomSelect
              ariaLabel="Filter screens"
              value={screenFilter}
              onChange={setScreenFilter}
              options={[
                { value: '', label: 'All screens' },
                { value: 'slow', label: 'Slower than 3 seconds' },
                { value: 'critical', label: 'High-priority visual issues' },
              ]}
              className="min-w-[180px]"
            />
            <button
              type="button"
              onClick={() => {
                setScreenQuery('');
                setScreenFilter('');
              }}
              className="px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
            >
              Reset
            </button>
          </div>

          <p className="text-xs font-semibold text-on-surface">
            {filteredScreens.length} of {model.screenAudit.totalScreens} screens
          </p>

          <div className="bg-surface-container border border-outline rounded-xl overflow-hidden shadow-xs">
            <div className="overflow-auto max-h-[65vh]">
              <table className="w-full text-left border-collapse text-sm tabular-nums">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                    <th className="py-3 px-4 w-[28%]">Screen</th>
                    <th className="py-3 px-4 w-[14%]">Page Load Speed</th>
                    <th className="py-3 px-4 w-[12%]">First Display</th>
                    <th className="py-3 px-4 w-[14%]">Speed Alerts</th>
                    <th className="py-3 px-4 w-[32%]">Visual &amp; Usability Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline">
                  {filteredScreens.map((s) => (
                    <tr key={s.id} className="hover:bg-surface/60">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-on-surface">{s.screenName}</div>
                        <div className="text-xs text-muted">{s.moduleName}</div>
                      </td>
                      <td
                        className={`py-2.5 px-4 font-mono text-xs ${
                          s.isSlow ? 'text-error font-bold' : 'text-on-surface-variant'
                        }`}
                      >
                        {s.loadSec.toFixed(2)} s
                      </td>
                      <td className="py-2.5 px-4 font-mono text-xs text-on-surface-variant">
                        {s.fcpSec.toFixed(2)} s
                      </td>
                      <td className="py-2.5 px-4 text-xs text-on-surface-variant">{s.perfFlags}</td>
                      <td className="py-2.5 px-4 text-xs">
                        <div className="font-semibold text-on-surface">
                          {s.findingsCount} notes · {s.highOrCritCount} high priority
                        </div>
                        <div className="text-muted mt-0.5">{s.catSummary}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {/* SECTION 05: Recommended Next Steps */}
      <section
        id="checks"
        className="scroll-mt-16 bg-surface-container border border-outline rounded-2xl p-6 shadow-xs print-break-inside-avoid"
      >
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-700 mb-1">
          05 &nbsp; / &nbsp; Recommended Next Steps
        </p>
        <h2 className="font-headline text-2xl font-bold text-on-surface mb-4">
          Action plan before the next release
        </h2>
        <ol className="list-decimal pl-5 space-y-3 text-sm text-on-surface-variant">
          {model.checklist.map((step, idx) => (
            <li key={idx} className="pl-1 marker:font-bold marker:text-amber-700">
              <strong className="text-on-surface">{step.title}</strong> {step.body}
            </li>
          ))}
        </ol>
      </section>

      {/* Footer */}
      <footer className="border-t border-outline pt-5 text-xs text-muted flex flex-wrap items-center justify-between gap-3">
        <p>
          <strong className="text-on-surface">Run Details</strong> — Product:{' '}
          {model.footerMeta.project} · Environment: {model.footerMeta.environment} · Version:{' '}
          {model.footerMeta.buildVersion} · Date: {model.footerMeta.executedAt}
        </p>
        {safeStagingUrl && (
          <a
            href={safeStagingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-info hover:underline font-medium"
          >
            Open App <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </footer>

      <ScreenshotModal
        open={shotModal.open}
        onClose={() => setShotModal({ open: false, title: '', subtitle: '', path: null })}
        title={shotModal.title}
        subtitle={shotModal.subtitle}
        storagePath={shotModal.path}
      />

      {/* Edit Summary Notes Modal */}
      {editModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-2xl bg-surface-container border border-outline rounded-2xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-outline pb-3 mb-4">
              <h2 className="font-headline text-lg font-bold text-on-surface">
                Edit Quality Summary Notes
              </h2>
              <button
                type="button"
                onClick={() => setEditModalOpen(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveReviewNotes} className="flex flex-col gap-4">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">Summary Headline</span>
                <input
                  type="text"
                  value={editForm.headline}
                  onChange={(e) => setEditForm((f) => ({ ...f, headline: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-outline-strong text-sm"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">Executive Overview</span>
                <textarea
                  rows={3}
                  value={editForm.summary}
                  onChange={(e) => setEditForm((f) => ({ ...f, summary: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-outline-strong text-sm"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium">Important Alert Heading (optional)</span>
                  <input
                    type="text"
                    value={editForm.alertTitle}
                    onChange={(e) => setEditForm((f) => ({ ...f, alertTitle: e.target.value }))}
                    placeholder="e.g. Hold release until stock fix is verified"
                    className="px-3 py-2 rounded-lg border border-outline-strong text-sm"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium">Alert Message (optional)</span>
                  <input
                    type="text"
                    value={editForm.alertBody}
                    onChange={(e) => setEditForm((f) => ({ ...f, alertBody: e.target.value }))}
                    placeholder="Plain-English details for the team"
                    className="px-3 py-2 rounded-lg border border-outline-strong text-sm"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">Summary Notes</span>
                <textarea
                  rows={2}
                  value={editForm.reconciliationNote}
                  onChange={(e) =>
                    setEditForm((f) => ({ ...f, reconciliationNote: e.target.value }))
                  }
                  className="px-3 py-2 rounded-lg border border-outline-strong text-sm"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium">
                  Action Plan Items (one per line: <code>Heading | Details</code>)
                </span>
                <textarea
                  rows={4}
                  value={editForm.checklistText}
                  onChange={(e) => setEditForm((f) => ({ ...f, checklistText: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-outline-strong font-mono text-xs"
                />
              </label>

              {saveReviewError && (
                <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                  {saveReviewError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-outline-strong text-sm font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingReview}
                  className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingReview ? 'Saving…' : 'Save Summary'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
