import { useMemo, useState } from 'react';
import {
  BarChart,
  Bar,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from 'recharts';
import { RefreshCw, FileDown, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { formatAgeFromIso } from '../lib/security';
import { useDedupedQuery, getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';
import { BugStatusBadge, SeverityBadge, SignoffBadge } from '../components/StatusBadges';
import CustomSelect from '../components/CustomSelect';

const SEVERITY_COLORS = {
  Critical: '#DC2626',
  High: '#D97706',
  Medium: '#F5C400',
  Low: '#94A3B8',
};

export default function OverviewPage() {
  const { profile, role } = useAuth();
  const canSignOff = role === 'admin' || role === 'qc_engineer';
  const [projectFilter, setProjectFilter] = useState('all');
  const [dateRange, setDateRange] = useState('30d');
  const [trendBucket, setTrendBucket] = useState('weekly');
  const [productMetric, setProductMetric] = useState('passRate');
  const [compactMode, setCompactMode] = useState(role === 'management');
  const [signoffError, setSignoffError] = useState('');
  const [drawer, setDrawer] = useState({ open: false, title: '', subtitle: '', items: [], type: '' });

  const cutoffIso = useMemo(() => {
    if (dateRange === 'all') return null;
    const days = dateRange === '7d' ? 7 : dateRange === '30d' ? 30 : 90;
    return new Date(Date.now() - days * 86400000).toISOString();
  }, [dateRange]);

  const { data: overview, loading, error, refetch } = useDedupedQuery(
    `overview:full:${projectFilter}:${dateRange}`,
    async () => {
      const applyProject = (q) => (projectFilter !== 'all' ? q.eq('project_id', projectFilter) : q);

      let runsQ = applyProject(
        supabase
          .from('test_runs')
          .select(
            'id, project_id, total_tests, passed, failed, skipped, blocked, new_bugs_count, existing_issues_count, executed_at'
          )
          .order('executed_at', { ascending: false })
          .limit(300)
      );
      if (cutoffIso) runsQ = runsQ.gte('executed_at', cutoffIso);

      const [
        projectsRes,
        runsRes,
        casesRes,
        screensRes,
        releasesRes,
        bugsRes,
        bugIntelRes,
        velocityRes,
        contribRes,
        auditRunsRes,
      ] = await Promise.all([
        supabase.from('projects').select('id, name, slug').order('name'),
        runsQ,
        applyProject(
          supabase
            .from('test_cases')
            .select('id, project_id, screen_id, execution_type')
            .eq('is_active', true)
            .limit(2000)
        ),
        applyProject(supabase.from('screens').select('id, project_id').limit(1000)),
        applyProject(
          supabase
            .from('releases')
            .select('id, project_id, name, environment, build_version, signoff_status, updated_at, project:projects(name)')
            .order('updated_at', { ascending: false })
            .limit(20)
        ),
        applyProject(
          supabase
            .from('bugs')
            .select('id, project_id, bug_key, title, category, severity, status, build_version, reopen_count, first_seen_at, updated_at')
            .order('first_seen_at', { ascending: false })
            .limit(500)
        ),
        applyProject(
          supabase
            .from('v_bug_intelligence')
            .select('project_id, open_total, open_critical, avg_open_age_days, avg_retest_wait_hours')
        ),
        applyProject(
          supabase
            .from('v_weekly_velocity')
            .select('project_id, week_start, iso_week_label, new_coverage_added, defects_opened, defects_resolved')
            .order('week_start', { ascending: false })
            .limit(50)
        ),
        supabase
          .from('v_qc_engineer_contribution')
          .select('user_id, full_name, email, tests_executed, bugs_identified, bugs_verified, pass_rate_pct'),
        applyProject(
          supabase
            .from('audit_runs')
            .select('id, project_id, total_screens, median_ttfb_ms, median_fcp_ms, median_load_ms, median_page_weight_kb, avg_ux_score, executed_at')
            .order('executed_at', { ascending: false })
            .limit(20)
        ),
      ]);

      const firstQueryError = [
        projectsRes,
        runsRes,
        casesRes,
        screensRes,
        releasesRes,
        bugsRes,
        bugIntelRes,
        velocityRes,
        contribRes,
        auditRunsRes,
      ].find((res) => res?.error)?.error;
      if (firstQueryError) throw firstQueryError;

      // Pick the latest audit_run per project so All Projects shows screens from every audited product
      const latestAuditByProject = new Map();
      for (const ar of auditRunsRes.data || []) {
        if (!latestAuditByProject.has(ar.project_id)) {
          latestAuditByProject.set(ar.project_id, ar);
        }
      }
      const latestAudits = Array.from(latestAuditByProject.values());
      const latestAuditIds = latestAudits.map((a) => a.id);

      let auditScreens = [];
      if (latestAuditIds.length > 0) {
        const { data: scData, error: scErr } = await supabase
          .from('audit_screen_results')
          .select('id, audit_run_id, project_id, screen_code, screen_name, ux_score_pct, ttfb_ms, effective_full_load_ms, horizontal_overflow, small_targets_count, defects')
          .in('audit_run_id', latestAuditIds)
          .order('ux_score_pct', { ascending: true })
          .limit(200);
        if (scErr) throw scErr;
        auditScreens = scData || [];
      }

      return {
        projects: projectsRes.data || [],
        runs: [...(runsRes.data || [])].reverse(),
        cases: casesRes.data || [],
        screens: screensRes.data || [],
        releases: releasesRes.data || [],
        bugs: bugsRes.data || [],
        bugIntel: bugIntelRes.data || [],
        velocity: [...(velocityRes.data || [])].reverse(),
        contributors: contribRes.data || [],
        latestAudits,
        auditScreens,
      };
    },
    [projectFilter, dateRange]
  );

  const metrics = useMemo(() => {
    if (!overview) return null;

    const projectNameMap = new Map();
    for (const p of overview.projects) projectNameMap.set(p.id, p.name);

    const totalExec = overview.runs.reduce((s, r) => s + (r.total_tests || 0), 0);
    const totalPass = overview.runs.reduce((s, r) => s + (r.passed || 0), 0);
    const passRate = totalExec > 0 ? Number(((totalPass / totalExec) * 100).toFixed(1)) : 0;

    const totalCases = overview.cases.length;
    const autoCases = overview.cases.filter((c) => c.execution_type === 'automated').length;
    const autoCov = totalCases > 0 ? Number(((autoCases / totalCases) * 100).toFixed(1)) : 0;

    const totalScreens = overview.screens.length;
    const coveredScreenIds = new Set(overview.cases.map((c) => c.screen_id).filter(Boolean));
    const screensWithCases = coveredScreenIds.size;
    const screensWithoutCases = Math.max(0, totalScreens - screensWithCases);
    const screenCovPct = totalScreens > 0 ? Number(((screensWithCases / totalScreens) * 100).toFixed(1)) : 0;

    const newBugsFromRuns = overview.runs.reduce((s, r) => s + (r.new_bugs_count || 0), 0);
    const knownIssuesFromRuns = overview.runs.reduce((s, r) => s + (r.existing_issues_count || 0), 0);

    const openBugs = overview.bugs.filter((b) => b.status !== 'Verified / Closed');
    const openTotal = openBugs.length;
    const openCrit = openBugs.filter((b) => b.severity === 'Critical').length;
    const openHigh = openBugs.filter((b) => b.severity === 'High').length;
    const openMed = openBugs.filter((b) => b.severity === 'Medium').length;
    const openLow = openBugs.filter((b) => b.severity === 'Low').length;

    const lifecycleCounts = {
      Open: overview.bugs.filter((b) => b.status === 'Open').length,
      'In Progress': overview.bugs.filter((b) => b.status === 'In Progress').length,
      'Ready for Retest': overview.bugs.filter((b) => b.status === 'Ready for Retest').length,
      'Verified / Closed': overview.bugs.filter((b) => b.status === 'Verified / Closed').length,
    };

    const totalReopened = overview.bugs.filter((b) => (b.reopen_count || 0) > 0).length;
    const verifiedCount = lifecycleCounts['Verified / Closed'];
    const reopenRate =
      overview.bugs.length > 0
        ? ((totalReopened / overview.bugs.length) * 100).toFixed(1)
        : '0.0';

    const avgWaitHrs =
      overview.bugIntel.length > 0
        ? (
            overview.bugIntel.reduce((s, b) => s + Number(b.avg_retest_wait_hours || 0), 0) /
            overview.bugIntel.length
          ).toFixed(1)
        : '0.0';
    const avgAgeDays =
      overview.bugIntel.length > 0
        ? (
            overview.bugIntel.reduce((s, b) => s + Number(b.avg_open_age_days || 0), 0) /
            overview.bugIntel.length
          ).toFixed(1)
        : '0.0';

    // Bug Aging Buckets
    const nowMs = Date.now();
    const agingBuckets = [
      { label: '0–3 Days', count: 0, color: '#16A34A' },
      { label: '4–7 Days', count: 0, color: '#F5C400' },
      { label: '8–15 Days', count: 0, color: '#D97706' },
      { label: '16–30 Days', count: 0, color: '#EA580C' },
      { label: '> 30 Days', count: 0, color: '#DC2626' },
    ];
    for (const b of openBugs) {
      const days = (nowMs - new Date(b.first_seen_at).getTime()) / 86400000;
      if (days <= 3) agingBuckets[0].count += 1;
      else if (days <= 7) agingBuckets[1].count += 1;
      else if (days <= 15) agingBuckets[2].count += 1;
      else if (days <= 30) agingBuckets[3].count += 1;
      else agingBuckets[4].count += 1;
    }

    // Defect Classification breakdown
    const catMap = new Map();
    for (const b of openBugs) {
      const cat = b.category || 'Other';
      catMap.set(cat, (catMap.get(cat) || 0) + 1);
    }
    const classificationItems = [
      { label: 'New Bugs (Runs)', count: newBugsFromRuns, color: '#F5C400' },
      { label: 'Known Defects', count: catMap.get('Known Defect') || 0, color: '#4B5563' },
      { label: 'UI / Visual', count: catMap.get('UI / Visual') || 0, color: '#DC2626' },
      { label: 'System Bugs', count: catMap.get('System Bug') || 0, color: '#1D4ED8' },
      { label: 'Existing Issues (Runs)', count: knownIssuesFromRuns, color: '#15803D' },
    ].filter((x) => x.count > 0 || x.label === 'New Bugs (Runs)' || x.label === 'Known Defects');
    const classTotal = Math.max(1, classificationItems.reduce((s, x) => s + x.count, 0));

    // Severity Donut Data
    const severityData = [
      { name: 'Critical', value: openCrit, color: SEVERITY_COLORS.Critical },
      { name: 'High', value: openHigh, color: SEVERITY_COLORS.High },
      { name: 'Medium', value: openMed, color: SEVERITY_COLORS.Medium },
      { name: 'Low', value: openLow, color: SEVERITY_COLORS.Low },
    ];

    // Weekly velocity & New vs Resolved Bugs
    const velMap = new Map();
    for (const v of overview.velocity) {
      const key = v.iso_week_label || v.week_start;
      const cur = velMap.get(key) || {
        week: key,
        newCoverage: 0,
        defectsResolved: 0,
        defectsOpened: 0,
      };
      cur.newCoverage += Number(v.new_coverage_added || 0);
      cur.defectsResolved += Number(v.defects_resolved || 0);
      cur.defectsOpened += Number(v.defects_opened || 0);
      velMap.set(key, cur);
    }

    // Execution trend bucketed by Daily / Weekly / Monthly
    const trendMap = new Map();
    for (const r of overview.runs) {
      const d = new Date(r.executed_at);
      let key = r.executed_at.slice(0, 10);
      if (trendBucket === 'monthly') key = r.executed_at.slice(0, 7);
      else if (trendBucket === 'weekly') {
        const day = d.getUTCDay();
        const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
        const mon = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff));
        key = mon.toISOString().slice(0, 10);
      }
      const cur = trendMap.get(key) || { period: key, passed: 0, failed: 0, skipped: 0, blocked: 0 };
      cur.passed += r.passed || 0;
      cur.failed += r.failed || 0;
      cur.skipped += r.skipped || 0;
      cur.blocked += r.blocked || 0;
      trendMap.set(key, cur);
    }

    // Product-wise rows
    const productRows = overview.projects.map((p) => {
      const pRuns = overview.runs.filter((r) => r.project_id === p.id);
      const pCases = overview.cases.filter((c) => c.project_id === p.id);
      const pExec = pRuns.reduce((s, r) => s + (r.total_tests || 0), 0);
      const pPass = pRuns.reduce((s, r) => s + (r.passed || 0), 0);
      const pAuto = pCases.filter((c) => c.execution_type === 'automated').length;
      const bi = overview.bugIntel.find((b) => b.project_id === p.id);
      const rel = overview.releases.find((r) => r.project_id === p.id);
      return {
        id: p.id,
        name: p.name,
        totalCases: pCases.length,
        executed: pExec,
        passRate: pExec > 0 ? Number(((pPass / pExec) * 100).toFixed(1)) : 0,
        autoCov: pCases.length > 0 ? Number(((pAuto / pCases.length) * 100).toFixed(1)) : 0,
        openBugs: bi?.open_total || 0,
        criticalBugs: bi?.open_critical || 0,
        avgAge: Number(bi?.avg_open_age_days || 0),
        releaseStatus: rel?.signoff_status || 'Pending',
      };
    });

    // Performance & UI/UX Audit Summary across selected project(s)' latest audits
    const validTtfb = overview.latestAudits.map((a) => Number(a.median_ttfb_ms)).filter((v) => v > 0);
    const validFcp = overview.latestAudits.map((a) => Number(a.median_fcp_ms)).filter((v) => v > 0);
    const validLoad = overview.latestAudits.map((a) => Number(a.median_load_ms)).filter((v) => v > 0);
    const validWeight = overview.latestAudits.map((a) => Number(a.median_page_weight_kb)).filter((v) => v > 0);
    const validUx = overview.latestAudits.map((a) => Number(a.avg_ux_score)).filter((v) => v > 0);

    const avgOf = (arr) =>
      arr.length > 0 ? (arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1) : null;

    const auditSummary = {
      ttfbMs: avgOf(validTtfb),
      fcpMs: avgOf(validFcp),
      loadMs: avgOf(validLoad),
      weightKb: avgOf(validWeight),
      avgUx: avgOf(validUx),
      totalAuditedScreens: overview.latestAudits.reduce((s, a) => s + (a.total_screens || 0), 0),
    };

    const enrichedAuditScreens = overview.auditScreens.map((sc) => ({
      ...sc,
      projectName: projectNameMap.get(sc.project_id) || 'Project',
    }));

    return {
      totalExec,
      totalPass,
      passRate,
      totalCases,
      autoCases,
      autoCov,
      totalScreens,
      screensWithCases,
      screensWithoutCases,
      screenCovPct,
      openTotal,
      openCrit,
      openHigh,
      openMed,
      openLow,
      lifecycleCounts,
      totalReopened,
      verifiedCount,
      reopenRate,
      readyRetest: lifecycleCounts['Ready for Retest'],
      avgWaitHrs,
      avgAgeDays,
      agingBuckets,
      classificationItems,
      classTotal,
      severityData,
      velocitySeries: Array.from(velMap.values()).slice(-8),
      executionTrend: Array.from(trendMap.values()).slice(-12),
      productRows,
      auditSummary,
      auditScreens: enrichedAuditScreens,
      primaryRelease: overview.releases[0] || null,
    };
  }, [overview, trendBucket]);

  async function handleSignoffChange(releaseId, nextStatus) {
    if (!canSignOff) return;
    setSignoffError('');
    const { error: err } = await supabase
      .from('releases')
      .update({
        signoff_status: nextStatus,
        signed_off_by: profile?.id || null,
        signed_off_at: new Date().toISOString(),
      })
      .eq('id', releaseId);
    if (err) {
      setSignoffError(
        getFriendlyErrorMessage(err, "Couldn't update the sign-off status. Please try again.")
      );
      return;
    }
    refetch();
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Controls */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold text-on-surface">
            Quality Overview
          </h1>
          <p className="text-sm text-muted mt-0.5">
            Multi-product software quality, test coverage, defect intelligence &amp; release readiness
          </p>
        </div>

        <div className="no-print flex flex-wrap items-center gap-2">
          <CustomSelect
            ariaLabel="Filter by Project"
            value={projectFilter}
            onChange={setProjectFilter}
            options={[
              { value: 'all', label: `All Projects (${overview?.projects?.length || 0})` },
              ...(overview?.projects || []).map((p) => ({ value: p.id, label: p.name })),
            ]}
            className="min-w-[165px]"
          />

          <CustomSelect
            ariaLabel="Filter by Date Range"
            value={dateRange}
            onChange={setDateRange}
            options={[
              { value: '7d', label: 'Last 7 Days' },
              { value: '30d', label: 'Last 30 Days' },
              { value: '90d', label: 'Last 90 Days' },
              { value: 'all', label: 'All Time' },
            ]}
            className="min-w-[140px]"
          />

          <button
            type="button"
            onClick={() => setCompactMode((v) => !v)}
            className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container hover:bg-surface-variant text-xs font-medium cursor-pointer"
          >
            {compactMode ? 'Full Engineering View' : 'Executive View'}
          </button>

          <button
            type="button"
            onClick={refetch}
            title="Refresh"
            className="p-2 rounded-lg border border-outline-strong bg-surface-container hover:bg-surface-variant cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold cursor-pointer"
          >
            <FileDown className="w-4 h-4" />
            Download PDF
          </button>
        </div>
      </header>

      {error && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {signoffError && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {signoffError}
        </div>
      )}

      {loading || !metrics ? (
        <div className="bg-surface-container border border-outline rounded-2xl p-10 text-center text-sm text-muted">
          Loading quality overview…
        </div>
      ) : (
        <>
          {/* SECTION 1: Executive QC Overview */}
          <section aria-label="1. Executive QC Overview" className="flex flex-col gap-4">
            <h2 className="font-headline text-base font-bold text-on-surface">
              1. Executive QC Overview
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {/* KPI 1: Overall Pass Rate with circular ring */}
              <article className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex items-center justify-between gap-3">
                <div>
                  <span className="text-xs font-medium text-muted">Overall Pass Rate</span>
                  <p className="font-headline text-3xl font-bold tabular-nums mt-1">
                    {metrics.passRate}%
                  </p>
                  <p className="text-xs text-muted mt-1 tabular-nums">
                    {metrics.totalPass} / {metrics.totalExec} executed
                  </p>
                </div>
                <svg viewBox="0 0 64 64" className="w-14 h-14 shrink-0" aria-hidden="true">
                  <circle cx="32" cy="32" r="26" fill="none" stroke="#EAECEF" strokeWidth="6" />
                  <circle
                    cx="32"
                    cy="32"
                    r="26"
                    fill="none"
                    stroke={metrics.passRate >= 90 ? '#15803D' : '#D97706'}
                    strokeWidth="6"
                    strokeDasharray="163.36"
                    strokeDashoffset={(163.36 * (1 - metrics.passRate / 100)).toFixed(2)}
                    strokeLinecap="round"
                    transform="rotate(-90 32 32)"
                  />
                  <text
                    x="32"
                    y="36"
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="700"
                    fill="#111827"
                  >
                    {Math.round(metrics.passRate)}%
                  </text>
                </svg>
              </article>

              {/* KPI 2: Automated Checks with progress bar */}
              <article className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between">
                <span className="text-xs font-medium text-muted">Automated Checks</span>
                <div className="mt-1">
                  <p className="font-headline text-3xl font-bold tabular-nums">{metrics.autoCov}%</p>
                  <p className="text-xs text-muted mt-1 tabular-nums">
                    {metrics.autoCases} automated / {metrics.totalCases} total checks
                  </p>
                </div>
                <div className="w-full h-1.5 bg-surface-variant rounded-full mt-3 overflow-hidden">
                  <div
                    className="h-full bg-primary rounded-full"
                    style={{ width: `${metrics.autoCov}%` }}
                  />
                </div>
              </article>

              {/* KPI 3: Open Defects */}
              <button
                type="button"
                onClick={() =>
                  setDrawer({
                    open: true,
                    title: 'Open Defects',
                    subtitle: `${metrics.openTotal} unresolved issues`,
                    type: 'bugs',
                    items: overview.bugs.filter((b) => b.status !== 'Verified / Closed'),
                  })
                }
                className="text-left bg-surface-container border border-outline hover:border-primary-hover rounded-2xl p-5 shadow-xs flex flex-col justify-between cursor-pointer transition-colors"
              >
                <div className="flex items-center justify-between w-full">
                  <span className="text-xs font-medium text-muted">Open Defects</span>
                  {metrics.openCrit > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-error text-white text-[11px] font-semibold">
                      {metrics.openCrit} Critical
                    </span>
                  )}
                </div>
                <div className="mt-1">
                  <p className="font-headline text-3xl font-bold tabular-nums">{metrics.openTotal}</p>
                  <p className="text-xs text-muted mt-1 tabular-nums">
                    {metrics.openCrit} Crit · {metrics.openHigh} High · {metrics.openMed + metrics.openLow} Med/Low
                  </p>
                </div>
              </button>

              {/* KPI 4: Ready for Retest */}
              <button
                type="button"
                onClick={() =>
                  setDrawer({
                    open: true,
                    title: 'Ready for Retest Queue',
                    subtitle: 'Fixed by developers — awaiting QC verification',
                    type: 'bugs',
                    items: overview.bugs.filter((b) => b.status === 'Ready for Retest'),
                  })
                }
                className="text-left bg-surface-container border border-outline hover:border-primary-hover rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-2 cursor-pointer transition-colors"
              >
                <div className="flex items-center justify-between w-full">
                  <span className="text-xs font-medium text-muted">Ready for Retest</span>
                  <span className="px-2 py-0.5 rounded-full bg-info text-white text-[11px] font-semibold">
                    Queue
                  </span>
                </div>
                <div>
                  <p className="font-headline text-3xl font-bold tabular-nums">
                    {metrics.readyRetest}
                  </p>
                  <p className="text-xs text-muted mt-1 tabular-nums">
                    Avg wait: {metrics.avgWaitHrs}h · Click to inspect →
                  </p>
                </div>
              </button>
            </div>

            {/* Defect Classification Overview + Release Health Overview */}
            {!compactMode && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-4">
                  <div>
                    <h3 className="font-headline text-sm font-bold text-on-surface">
                      Defect Classification Overview
                    </h3>
                    <p className="text-xs text-muted">
                      Active defects &amp; run failures grouped by category
                    </p>
                  </div>
                  <div className="w-full h-3.5 rounded-md overflow-hidden flex bg-surface-variant">
                    {metrics.classificationItems.map((item) => (
                      <div
                        key={item.label}
                        style={{
                          width: `${(item.count / metrics.classTotal) * 100}%`,
                          backgroundColor: item.color,
                        }}
                        title={`${item.label}: ${item.count}`}
                      />
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs tabular-nums">
                    {metrics.classificationItems.map((item) => (
                      <div key={item.label} className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                          <span
                            className="w-2.5 h-2.5 rounded-sm inline-block"
                            style={{ backgroundColor: item.color }}
                          />
                          {item.label}
                        </span>
                        <span className="font-semibold">{item.count}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-headline text-sm font-bold text-on-surface">
                        Release Health Overview
                      </h3>
                      <p className="text-xs text-muted">
                        Active releases and official QC sign-off status
                      </p>
                    </div>
                    <span className="text-xs text-muted tabular-nums">
                      {overview.releases.length} Releases
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-outline text-muted uppercase bg-surface-container-low">
                          <th className="py-2 px-3">Release</th>
                          <th className="py-2 px-3">Project</th>
                          <th className="py-2 px-3">Env</th>
                          <th className="py-2 px-3 text-right">QC Sign-Off</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline">
                        {overview.releases.map((rel) => (
                          <tr key={rel.id}>
                            <td className="py-2 px-3 font-mono font-semibold">{rel.name}</td>
                            <td className="py-2 px-3 text-on-surface-variant">
                              {rel.project?.name}
                            </td>
                            <td className="py-2 px-3">{rel.environment}</td>
                            <td className="py-2 px-3 text-right">
                              {canSignOff ? (
                                <CustomSelect
                                  size="sm"
                                  ariaLabel={`Sign-off for ${rel.name}`}
                                  value={rel.signoff_status}
                                  onChange={(val) => handleSignoffChange(rel.id, val)}
                                  options={[
                                    'Pending',
                                    'Approved',
                                    'Approved with Risks',
                                    'Blocked',
                                  ].map((s) => ({ value: s, label: s }))}
                                  className="min-w-[145px]"
                                />
                              ) : (
                                <SignoffBadge status={rel.signoff_status} />
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* SECTION 2: Product-wise QC Performance */}
          <section aria-label="2. Product-wise QC Performance" className="flex flex-col gap-4 print-break-inside-avoid">
            <h2 className="font-headline text-base font-bold text-on-surface">
              2. Product-wise QC Performance
            </h2>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-headline text-sm font-bold text-on-surface">
                    Product Quality Comparison
                  </h3>
                  <CustomSelect
                    size="sm"
                    ariaLabel="Comparison metric"
                    value={productMetric}
                    onChange={setProductMetric}
                    options={[
                      { value: 'passRate', label: 'Overall Pass Rate (%)' },
                      { value: 'autoCov', label: 'Automated Checks (%)' },
                      { value: 'openBugs', label: 'Open Defects (count)' },
                      { value: 'avgAge', label: 'Avg Defect Age (days)' },
                    ]}
                    className="min-w-[175px]"
                  />
                </div>
                <div className="flex flex-col gap-3.5 text-xs tabular-nums">
                  {metrics.productRows.map((row) => {
                    const val = row[productMetric] ?? 0;
                    const maxVal =
                      productMetric === 'openBugs'
                        ? Math.max(10, ...metrics.productRows.map((r) => r.openBugs))
                        : productMetric === 'avgAge'
                        ? Math.max(10, ...metrics.productRows.map((r) => r.avgAge))
                        : 100;
                    const pct = Math.min(100, (val / maxVal) * 100);
                    const suffix =
                      productMetric === 'passRate' || productMetric === 'autoCov'
                        ? '%'
                        : productMetric === 'avgAge'
                        ? 'd'
                        : '';
                    return (
                      <div key={row.id}>
                        <div className="flex justify-between mb-1">
                          <span className="font-semibold text-on-surface">{row.name}</span>
                          <span className="font-semibold">
                            {val}
                            {suffix}
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-surface-variant rounded-full overflow-hidden">
                          <div
                            className="h-full bg-primary rounded-full"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="lg:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-outline text-muted uppercase bg-surface-container-low">
                      <th className="py-2 px-2.5">Product Name</th>
                      <th className="py-2 px-2.5 text-right">Total Cases</th>
                      <th className="py-2 px-2.5 text-right">Executed</th>
                      <th className="py-2 px-2.5 text-right">Pass Rate</th>
                      <th className="py-2 px-2.5 text-right">Auto Cov.</th>
                      <th className="py-2 px-2.5 text-right">Open</th>
                      <th className="py-2 px-2.5 text-right">Crit.</th>
                      <th className="py-2 px-2.5 text-right">Release</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline tabular-nums">
                    {metrics.productRows.map((row) => (
                      <tr
                        key={row.id}
                        onClick={() => setProjectFilter(row.id)}
                        className="hover:bg-primary-tint/40 cursor-pointer"
                      >
                        <td className="py-2.5 px-2.5 font-semibold text-on-surface">{row.name}</td>
                        <td className="py-2.5 px-2.5 text-right">{row.totalCases}</td>
                        <td className="py-2.5 px-2.5 text-right">{row.executed}</td>
                        <td className="py-2.5 px-2.5 text-right font-semibold">{row.passRate}%</td>
                        <td className="py-2.5 px-2.5 text-right">{row.autoCov}%</td>
                        <td className="py-2.5 px-2.5 text-right">{row.openBugs}</td>
                        <td className="py-2.5 px-2.5 text-right font-semibold text-error">
                          {row.criticalBugs}
                        </td>
                        <td className="py-2.5 px-2.5 text-right">
                          <SignoffBadge status={row.releaseStatus} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {!compactMode && (
            <>
              {/* SECTION 3: Testing Progress & Coverage */}
              <section aria-label="3. Testing Progress & Coverage" className="flex flex-col gap-4 print-break-inside-avoid">
                <h2 className="font-headline text-base font-bold text-on-surface">
                  3. Testing Progress &amp; Coverage
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                      <div>
                        <h3 className="font-headline text-sm font-bold">A. Test Execution Trend</h3>
                        <p className="text-xs text-muted">Passed, Failed, Skipped &amp; Blocked</p>
                      </div>
                      <div className="no-print inline-flex rounded-lg border border-outline p-0.5 bg-surface">
                        {['daily', 'weekly', 'monthly'].map((b) => (
                          <button
                            key={b}
                            type="button"
                            onClick={() => setTrendBucket(b)}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer ${
                              trendBucket === b
                                ? 'bg-primary text-on-primary font-semibold'
                                : 'text-muted'
                            }`}
                          >
                            {b}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="h-60 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={metrics.executionTrend}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#EAECEF" />
                          <XAxis dataKey="period" tick={{ fontSize: 11 }} />
                          <YAxis tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Legend />
                          <Bar dataKey="passed" stackId="a" fill="#16A34A" name="Passed" />
                          <Bar dataKey="failed" stackId="a" fill="#DC2626" name="Failed" />
                          <Bar dataKey="blocked" stackId="a" fill="#D97706" name="Blocked" />
                          <Bar dataKey="skipped" stackId="a" fill="#9CA3AF" name="Skipped" />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="lg:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-headline text-sm font-bold text-on-surface">
                          B. Test Coverage Progress
                        </h3>
                        <p className="text-xs text-muted mt-0.5">
                          Screen &amp; suite coverage across{' '}
                          <strong className="text-on-surface">{metrics.totalScreens}</strong>{' '}
                          registered screens
                        </p>
                      </div>
                      <span className="shrink-0 px-2.5 py-1 rounded-full bg-surface border border-outline text-[11px] font-semibold text-on-surface tabular-nums">
                        {metrics.totalCases} Checks
                      </span>
                    </div>

                    {/* Compact KPI Summary Strip */}
                    <div className="grid grid-cols-3 gap-2 tabular-nums">
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted block">
                          Linked
                        </span>
                        <span className="font-headline text-lg font-bold text-success leading-tight">
                          {metrics.screenCovPct}%
                        </span>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted block">
                          Unlinked
                        </span>
                        <span className="font-headline text-lg font-bold text-amber-700 leading-tight">
                          {(100 - metrics.screenCovPct).toFixed(0)}%
                        </span>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted block">
                          Automated
                        </span>
                        <span className="font-headline text-lg font-bold text-info leading-tight">
                          {metrics.autoCov}%
                        </span>
                      </div>
                    </div>

                    {/* Progress Bars */}
                    <div className="flex flex-col gap-3 text-xs tabular-nums pt-1">
                      <div className="rounded-xl bg-surface/70 border border-outline/70 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-medium text-on-surface">
                            Screens with Test Cases{' '}
                            <span className="text-muted font-normal">
                              ({metrics.screensWithCases} / {metrics.totalScreens})
                            </span>
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-green-50 border border-green-200 text-[11px] font-bold text-success">
                            {metrics.screenCovPct}%
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-surface-variant rounded-full overflow-hidden">
                          <div
                            className="h-full bg-success rounded-full transition-all"
                            style={{ width: `${metrics.screenCovPct}%` }}
                          />
                        </div>
                      </div>

                      <div className="rounded-xl bg-surface/70 border border-outline/70 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-medium text-on-surface">
                            Screens without Linked Cases{' '}
                            <span className="text-muted font-normal">
                              ({metrics.screensWithoutCases} / {metrics.totalScreens})
                            </span>
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-primary-tint border border-primary/40 text-[11px] font-bold text-amber-900">
                            {(100 - metrics.screenCovPct).toFixed(1)}%
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-surface-variant rounded-full overflow-hidden">
                          <div
                            className="h-full bg-primary rounded-full transition-all"
                            style={{ width: `${Math.max(0, 100 - metrics.screenCovPct)}%` }}
                          />
                        </div>
                      </div>

                      <div className="rounded-xl bg-surface/70 border border-outline/70 px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-medium text-on-surface">
                            Automated Checks{' '}
                            <span className="text-muted font-normal">
                              ({metrics.autoCases} / {metrics.totalCases})
                            </span>
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-[11px] font-bold text-info">
                            {metrics.autoCov}%
                          </span>
                        </div>
                        <div className="w-full h-2.5 bg-surface-variant rounded-full overflow-hidden">
                          <div
                            className="h-full bg-info rounded-full transition-all"
                            style={{ width: `${metrics.autoCov}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              {/* SECTION 4: Bug & Defect Intelligence */}
              <section aria-label="4. Bug & Defect Intelligence" className="flex flex-col gap-4 print-break-inside-avoid">
                <h2 className="font-headline text-base font-bold text-on-surface">
                  4. Bug &amp; Defect Intelligence
                </h2>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4">
                  {/* A. Defect Severity Distribution */}
                  <div className="xl:col-span-4 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-3">
                    <h3 className="font-headline text-sm font-bold text-on-surface">
                      A. Defect Severity Distribution
                    </h3>
                    <div className="flex items-center gap-4">
                      <div className="w-28 h-28 shrink-0">
                        <ResponsiveContainer width="100%" height="100%">
                          <PieChart>
                            <Pie
                              data={metrics.severityData}
                              dataKey="value"
                              nameKey="name"
                              innerRadius={30}
                              outerRadius={48}
                              paddingAngle={2}
                            >
                              {metrics.severityData.map((entry) => (
                                <Cell key={entry.name} fill={entry.color} />
                              ))}
                            </Pie>
                            <Tooltip />
                          </PieChart>
                        </ResponsiveContainer>
                      </div>
                      <div className="flex-1 flex flex-col gap-2 text-xs tabular-nums">
                        {metrics.severityData.map((s) => (
                          <div key={s.name} className="flex justify-between">
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-full inline-block"
                                style={{ backgroundColor: s.color }}
                              />
                              {s.name}
                            </span>
                            <span className="font-semibold">{s.value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* B. Bug Lifecycle Funnel */}
                  <div className="xl:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-3">
                    <h3 className="font-headline text-sm font-bold text-on-surface">
                      B. Bug Lifecycle
                    </h3>
                    <div className="grid grid-cols-4 gap-2 text-center tabular-nums">
                      {[
                        { status: 'Open', label: 'Open', tone: 'border-error/25 text-error bg-error-tint/50' },
                        { status: 'In Progress', label: 'In Progress', tone: 'border-primary/40 text-amber-900 bg-primary-tint' },
                        { status: 'Ready for Retest', label: 'Ready Retest', tone: 'border-blue-200 text-info bg-blue-50' },
                        { status: 'Verified / Closed', label: 'Verified', tone: 'border-green-200 text-success bg-green-50' },
                      ].map((stage) => (
                        <button
                          key={stage.status}
                          type="button"
                          onClick={() =>
                            setDrawer({
                              open: true,
                              title: `Bugs: ${stage.status}`,
                              subtitle: 'Matching defect records',
                              type: 'bugs',
                              items: overview.bugs.filter((b) => b.status === stage.status),
                            })
                          }
                          className={`p-3 rounded-xl border ${stage.tone} cursor-pointer hover:opacity-90`}
                        >
                          <p className="text-[11px] font-semibold">{stage.label}</p>
                          <p className="font-headline text-xl font-bold text-on-surface mt-1">
                            {metrics.lifecycleCounts[stage.status]}
                          </p>
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted">
                      Click any stage to inspect matching bugs.
                    </p>
                  </div>

                  {/* E. Returned After Fix (Reopen Rate) */}
                  <div className="xl:col-span-3 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col justify-between gap-3">
                    <h3 className="font-headline text-sm font-bold text-on-surface">
                      E. Returned After Fix
                    </h3>
                    <div>
                      <p className="font-headline text-3xl font-bold text-on-surface tabular-nums">
                        {metrics.reopenRate}%
                      </p>
                      <p className="text-xs text-muted mt-1 tabular-nums">
                        {metrics.totalReopened} reopened / {overview.bugs.length} tracked
                      </p>
                    </div>
                    <p className="text-xs text-muted tabular-nums">
                      Avg Open Age: <strong className="text-on-surface">{metrics.avgAgeDays}d</strong>
                    </p>
                  </div>

                  {/* C. New Bugs vs Resolved Bugs */}
                  <div className="xl:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-headline text-sm font-bold text-on-surface">
                          C. New Bugs vs. Resolved Bugs
                        </h3>
                        <p className="text-xs text-muted mt-0.5">
                          Weekly defect inflow compared against verified resolutions
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
                        <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                          <span className="w-2.5 h-2.5 rounded-full bg-[#DC2626] inline-block" />
                          Opened
                        </span>
                        <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                          <span className="w-2.5 h-2.5 rounded-full bg-[#15803D] inline-block" />
                          Resolved
                        </span>
                      </div>
                    </div>
                    <div className="h-48 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        {metrics.velocitySeries.length <= 1 ? (
                          <BarChart
                            data={metrics.velocitySeries}
                            margin={{ top: 10, right: 16, left: -12, bottom: 0 }}
                            barGap={12}
                          >
                            <CartesianGrid
                              vertical={false}
                              strokeDasharray="3 3"
                              stroke="#E5E7EB"
                            />
                            <XAxis
                              dataKey="week"
                              axisLine={false}
                              tickLine={false}
                              tick={{ fontSize: 11, fill: '#6B7280', fontWeight: 500 }}
                              dy={6}
                            />
                            <YAxis
                              allowDecimals={false}
                              axisLine={false}
                              tickLine={false}
                              tick={{ fontSize: 11, fill: '#6B7280' }}
                            />
                            <Tooltip
                              cursor={{ fill: 'rgba(245, 196, 0, 0.08)' }}
                              contentStyle={{
                                borderRadius: '10px',
                                border: '1px solid #E5E7EB',
                                boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
                                fontSize: '12px',
                              }}
                            />
                            <Bar
                              dataKey="defectsOpened"
                              name="New Bugs Opened"
                              fill="#DC2626"
                              radius={[6, 6, 0, 0]}
                              barSize={40}
                            />
                            <Bar
                              dataKey="defectsResolved"
                              name="Bugs Resolved"
                              fill="#15803D"
                              radius={[6, 6, 0, 0]}
                              barSize={40}
                            />
                          </BarChart>
                        ) : (
                          <AreaChart
                            data={metrics.velocitySeries}
                            margin={{ top: 10, right: 16, left: -12, bottom: 0 }}
                          >
                            <defs>
                              <linearGradient id="openedGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#DC2626" stopOpacity={0.18} />
                                <stop offset="95%" stopColor="#DC2626" stopOpacity={0.01} />
                              </linearGradient>
                              <linearGradient id="resolvedGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="5%" stopColor="#15803D" stopOpacity={0.18} />
                                <stop offset="95%" stopColor="#15803D" stopOpacity={0.01} />
                              </linearGradient>
                            </defs>
                            <CartesianGrid
                              vertical={false}
                              strokeDasharray="3 3"
                              stroke="#E5E7EB"
                            />
                            <XAxis
                              dataKey="week"
                              axisLine={false}
                              tickLine={false}
                              tick={{ fontSize: 11, fill: '#6B7280', fontWeight: 500 }}
                              dy={6}
                            />
                            <YAxis
                              allowDecimals={false}
                              axisLine={false}
                              tickLine={false}
                              tick={{ fontSize: 11, fill: '#6B7280' }}
                            />
                            <Tooltip
                              contentStyle={{
                                borderRadius: '10px',
                                border: '1px solid #E5E7EB',
                                boxShadow: '0 4px 12px rgba(0,0,0,0.06)',
                                fontSize: '12px',
                              }}
                            />
                            <Area
                              type="monotone"
                              dataKey="defectsOpened"
                              name="New Bugs Opened"
                              stroke="#DC2626"
                              strokeWidth={2.5}
                              fill="url(#openedGrad)"
                              dot={{ r: 4, fill: '#DC2626', strokeWidth: 2, stroke: '#fff' }}
                              activeDot={{ r: 6 }}
                            />
                            <Area
                              type="monotone"
                              dataKey="defectsResolved"
                              name="Bugs Resolved"
                              stroke="#15803D"
                              strokeWidth={2.5}
                              fill="url(#resolvedGrad)"
                              dot={{ r: 4, fill: '#15803D', strokeWidth: 2, stroke: '#fff' }}
                              activeDot={{ r: 6 }}
                            />
                          </AreaChart>
                        )}
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* D. Bug Aging Analysis */}
                  <div className="xl:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-headline text-sm font-bold text-on-surface">
                          D. Bug Aging Analysis
                        </h3>
                        <p className="text-xs text-muted mt-0.5">
                          Age distribution of unresolved defects
                        </p>
                      </div>
                      <span className="shrink-0 px-2.5 py-0.5 rounded-full bg-surface border border-outline text-[11px] font-bold text-on-surface tabular-nums">
                        {metrics.openTotal} Open
                      </span>
                    </div>
                    <div className="flex-1 flex flex-col justify-center gap-2.5 text-xs tabular-nums">
                      {metrics.agingBuckets.map((bucket) => {
                        const pct =
                          metrics.openTotal > 0
                            ? Math.round((bucket.count / metrics.openTotal) * 100)
                            : 0;
                        return (
                          <div key={bucket.label} className="flex items-center gap-2.5">
                            <span className="w-[4.5rem] shrink-0 font-medium text-on-surface-variant">
                              {bucket.label}
                            </span>
                            <div className="flex-1 h-2.5 bg-surface-variant rounded-full overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: `${pct}%`,
                                  backgroundColor: bucket.color,
                                }}
                              />
                            </div>
                            <span className="w-8 text-right text-[11px] text-muted">{pct}%</span>
                            <span
                              className={`min-w-[2rem] text-center px-2 py-0.5 rounded-md font-bold text-[11px] border ${
                                bucket.count > 0
                                  ? 'text-on-surface border-outline bg-surface'
                                  : 'text-muted border-transparent bg-surface-variant/60'
                              }`}
                              style={
                                bucket.count > 0
                                  ? {
                                      borderColor: `${bucket.color}40`,
                                      backgroundColor: `${bucket.color}14`,
                                    }
                                  : undefined
                              }
                            >
                              {bucket.count}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </section>

              {/* SECTION 5: QC Team Productivity & Weekly Velocity */}
              <section aria-label="5. QC Team Productivity & Weekly Velocity" className="flex flex-col gap-4 print-break-inside-avoid">
                <h2 className="font-headline text-base font-bold text-on-surface">
                  5. QC Team Productivity &amp; Weekly Velocity
                </h2>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs">
                    <h3 className="font-headline text-sm font-bold text-on-surface mb-1">
                      A. Weekly QC Velocity
                    </h3>
                    <p className="text-xs text-muted mb-3">
                      New Test Coverage Added vs. Open Defects Resolved
                    </p>
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={metrics.velocitySeries}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#EAECEF" />
                          <XAxis dataKey="week" tick={{ fontSize: 11 }} />
                          <YAxis tick={{ fontSize: 11 }} />
                          <Tooltip />
                          <Legend />
                          <Bar
                            dataKey="newCoverage"
                            name="New Coverage Added"
                            fill="#F5C400"
                            radius={[4, 4, 0, 0]}
                          />
                          <Bar
                            dataKey="defectsResolved"
                            name="Defects Resolved"
                            fill="#16A34A"
                            radius={[4, 4, 0, 0]}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  <div className="lg:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs overflow-x-auto">
                    <h3 className="font-headline text-sm font-bold text-on-surface mb-3">
                      B. QC Engineer Contribution
                    </h3>
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-outline text-muted uppercase bg-surface-container-low">
                          <th className="py-2 px-2">Engineer</th>
                          <th className="py-2 px-2 text-right">Executed</th>
                          <th className="py-2 px-2 text-right">Logged</th>
                          <th className="py-2 px-2 text-right">Verified</th>
                          <th className="py-2 px-2 text-right">Pass %</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline tabular-nums">
                        {overview.contributors.map((c) => (
                          <tr key={c.user_id}>
                            <td className="py-2 px-2 font-semibold">{c.full_name || c.email}</td>
                            <td className="py-2 px-2 text-right">{c.tests_executed}</td>
                            <td className="py-2 px-2 text-right">{c.bugs_identified}</td>
                            <td className="py-2 px-2 text-right">{c.bugs_verified}</td>
                            <td className="py-2 px-2 text-right">{c.pass_rate_pct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>

              {/* SECTION 6: Performance, UI/UX & Release Readiness */}
              <section aria-label="6. Performance, UI/UX & Release Readiness" className="flex flex-col gap-4 print-break-inside-avoid">
                <h2 className="font-headline text-base font-bold text-on-surface">
                  6. Performance, UI/UX &amp; Release Readiness
                </h2>

                <div className="bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-headline text-sm font-bold text-on-surface">
                      A. Speed &amp; Performance Metrics
                    </h3>
                    {metrics.auditSummary.avgUx && (
                      <span className="text-xs font-mono text-muted">
                        Avg UX: {metrics.auditSummary.avgUx}%
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                    <div className="rounded-lg bg-surface p-3 border border-outline">
                      <span className="text-muted block">Server Response</span>
                      <span className="font-bold text-sm mt-0.5 block">
                        {metrics.auditSummary.ttfbMs ? `${metrics.auditSummary.ttfbMs} ms` : '—'}
                      </span>
                    </div>
                    <div className="rounded-lg bg-surface p-3 border border-outline">
                      <span className="text-muted block">First Display</span>
                      <span className="font-bold text-sm mt-0.5 block">
                        {metrics.auditSummary.fcpMs ? `${metrics.auditSummary.fcpMs} ms` : '—'}
                      </span>
                    </div>
                    <div className="rounded-lg bg-surface p-3 border border-outline">
                      <span className="text-muted block">Avg Page Load</span>
                      <span className="font-bold text-sm mt-0.5 block">
                        {metrics.auditSummary.loadMs ? `${metrics.auditSummary.loadMs} ms` : '—'}
                      </span>
                    </div>
                    <div className="rounded-lg bg-surface p-3 border border-outline">
                      <span className="text-muted block">Audited Screens</span>
                      <span className="font-bold text-sm mt-0.5 block">
                        {metrics.auditSummary.totalAuditedScreens}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* B. UI/UX Audit Heatmap with Project Name above Screen Name */}
                  <div className="lg:col-span-7 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="font-headline text-sm font-bold text-on-surface">
                          B. UI/UX Audit Heatmap
                        </h3>
                        <p className="text-xs text-muted mt-0.5">
                          Lowest-scoring screens across audited products — click any tile for findings
                        </p>
                      </div>
                      <div className="flex items-center gap-2 text-[10px] font-semibold text-muted">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-error" /> &lt;75%
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-amber-500" /> 75–89%
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-success" /> 90%+
                        </span>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                      {metrics.auditScreens.slice(0, 12).map((sc) => {
                        const score = Number(sc.ux_score_pct ?? 0);
                        const accentBorder =
                          score >= 90
                            ? 'border-l-success'
                            : score >= 75
                            ? 'border-l-amber-500'
                            : 'border-l-error';
                        const badgeTone =
                          score >= 90
                            ? 'bg-green-50 text-success border-green-200'
                            : score >= 75
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-error-tint text-error border-error/25';
                        return (
                          <button
                            key={sc.id}
                            type="button"
                            onClick={() =>
                              setDrawer({
                                open: true,
                                title: `${sc.screen_name} (${sc.screen_code})`,
                                subtitle: sc.projectName,
                                type: 'audit',
                                items: Array.isArray(sc.defects) ? sc.defects : [],
                              })
                            }
                            className={`text-left rounded-xl border border-outline border-l-4 ${accentBorder} bg-surface hover:bg-surface-container-low hover:shadow-xs px-3 py-2.5 transition-all cursor-pointer flex flex-col gap-1`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted truncate">
                                {sc.projectName}
                              </span>
                              <span
                                className={`shrink-0 px-1.5 py-0.5 rounded-md border font-mono text-[10px] font-bold tabular-nums ${badgeTone}`}
                              >
                                {score}%
                              </span>
                            </div>
                            <div className="text-xs font-semibold text-on-surface truncate">
                              {sc.screen_name}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* C. Release Readiness Scorecard */}
                  <div className="lg:col-span-5 bg-surface-container border border-outline rounded-2xl p-5 shadow-xs flex flex-col gap-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="font-headline text-sm font-bold text-on-surface">
                          C. Release Readiness Scorecard
                        </h3>
                        <p className="text-xs text-muted mt-0.5 truncate">
                          {metrics.primaryRelease
                            ? `${metrics.primaryRelease.name} · ${metrics.primaryRelease.environment}`
                            : 'Active Portfolio'}
                        </p>
                      </div>
                      {(() => {
                        const status = metrics.primaryRelease?.signoff_status || 'Pending';
                        const statusStyle =
                          status === 'Approved'
                            ? 'bg-green-50 text-success border-green-300'
                            : status === 'Blocked'
                            ? 'bg-error-tint text-error border-error/30'
                            : status === 'Approved with Risks'
                            ? 'bg-amber-50 text-amber-800 border-amber-300'
                            : 'bg-primary-tint text-amber-900 border-primary/60';
                        const dotColor =
                          status === 'Approved'
                            ? 'bg-success'
                            : status === 'Blocked'
                            ? 'bg-error'
                            : status === 'Approved with Risks'
                            ? 'bg-amber-600'
                            : 'bg-amber-600';
                        return (
                          <span
                            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-bold shadow-2xs ${statusStyle}`}
                          >
                            <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                            {status}
                          </span>
                        );
                      })()}
                    </div>

                    <dl className="grid grid-cols-2 gap-2.5 text-xs tabular-nums">
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">Overall Pass Rate</dt>
                        <dd className="font-headline text-base font-bold text-on-surface mt-0.5">
                          {metrics.passRate}%
                        </dd>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">Automated Checks</dt>
                        <dd className="font-headline text-base font-bold text-on-surface mt-0.5">
                          {metrics.autoCov}%
                        </dd>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">Critical Open Bugs</dt>
                        <dd className="font-headline text-base font-bold text-error mt-0.5">
                          {metrics.openCrit}{' '}
                          <span className="text-xs font-semibold">Critical</span>
                        </dd>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">High Open Bugs</dt>
                        <dd className="font-headline text-base font-bold text-amber-800 mt-0.5">
                          {metrics.openHigh} <span className="text-xs font-semibold">High</span>
                        </dd>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">Ready for Retest</dt>
                        <dd className="font-headline text-base font-bold text-info mt-0.5">
                          {metrics.readyRetest}{' '}
                          <span className="text-xs font-semibold">Queue</span>
                        </dd>
                      </div>
                      <div className="rounded-xl bg-surface border border-outline px-3 py-2.5">
                        <dt className="text-[11px] font-medium text-muted">UI/UX Audit Avg</dt>
                        <dd className="font-headline text-base font-bold text-success mt-0.5">
                          {metrics.auditSummary.avgUx ? `${metrics.auditSummary.avgUx}%` : '—'}
                        </dd>
                      </div>
                    </dl>

                    <p className="text-[11px] text-muted border-t border-outline pt-2.5">
                      Official QC sign-off is set manually in Section 1 Release Health Overview.
                    </p>
                  </div>
                </div>
              </section>
            </>
          )}
        </>
      )}

      {/* Slide-Over Detail Drawer */}
      {drawer.open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-md bg-surface-container h-full shadow-2xl border-l border-outline p-6 flex flex-col gap-4 overflow-y-auto">
            <div className="flex items-start justify-between border-b border-outline pb-3">
              <div>
                {drawer.subtitle && (
                  <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">
                    {drawer.subtitle}
                  </p>
                )}
                <h3 className="font-headline text-lg font-bold">{drawer.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setDrawer({ open: false, title: '', subtitle: '', items: [], type: '' })}
                aria-label="Close drawer"
                className="p-1.5 rounded-lg hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {drawer.items.length === 0 ? (
              <p className="text-sm text-muted">No items to display.</p>
            ) : drawer.type === 'bugs' ? (
              <div className="flex flex-col gap-3">
                {drawer.items.map((b) => (
                  <div key={b.id} className="rounded-xl border border-outline p-3 text-xs">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-mono text-muted">{b.bug_key}</span>
                      <SeverityBadge severity={b.severity} />
                    </div>
                    <p className="font-semibold text-on-surface">{b.title}</p>
                    <div className="mt-1.5 flex items-center justify-between text-muted">
                      <span>Open {formatAgeFromIso(b.first_seen_at)}</span>
                      <BugStatusBadge status={b.status} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {drawer.items.map((d, idx) => (
                  <div key={idx} className="rounded-xl border border-outline p-3 text-xs">
                    <span className="font-semibold text-on-surface block">
                      {d.category || 'UI/UX Defect'}
                    </span>
                    <p className="text-on-surface-variant mt-1">{d.detail || JSON.stringify(d)}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
