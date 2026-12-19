import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, ChevronLeft, ChevronRight } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { formatDurationMs, formatShortDate } from '../lib/security';
import { useDedupedQuery } from '../hooks/useSupabaseQuery';
import CustomSelect from '../components/CustomSelect';
import { ClassificationBadge } from '../components/StatusBadges';

const PAGE_SIZE = 25;

export default function TestRunsPage() {
  const [projectFilter, setProjectFilter] = useState('all');
  const [envFilter, setEnvFilter] = useState('all');
  const [branchFilter, setBranchFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(0);

  const { data: projects } = useDedupedQuery(
    'runs:projects',
    async () => {
      const { data } = await supabase.from('projects').select('id, name').order('name');
      return data || [];
    },
    []
  );

  const { data: runsResp, loading, error } = useDedupedQuery(
    `runs:list:${projectFilter}:${envFilter}:${branchFilter}:${statusFilter}:${page}`,
    async () => {
      const baseCols =
        'id, project_id, run_label, environment, build_version, git_branch, total_tests, passed, failed, skipped, blocked, new_bugs_count, existing_issues_count, duration_ms, executed_at, review_summary, project:projects(name)';

      const buildQuery = (cols) => {
        let q = supabase
          .from('test_runs')
          .select(cols, { count: 'exact' })
          .order('executed_at', { ascending: false })
          .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);

        if (projectFilter !== 'all') q = q.eq('project_id', projectFilter);
        if (envFilter !== 'all') q = q.eq('environment', envFilter);
        if (branchFilter !== 'all') q = q.eq('git_branch', branchFilter);
        if (statusFilter === 'failed') q = q.gt('failed', 0);
        if (statusFilter === 'passed') q = q.eq('failed', 0);
        return q;
      };

      let { data, count, error: qErr } = await buildQuery(`${baseCols}, retested_passed_count`);
      if (qErr && /retested_passed_count|column|schema cache/i.test(qErr.message)) {
        const fallback = await buildQuery(baseCols);
        data = fallback.data;
        count = fallback.count;
        qErr = fallback.error;
      }
      if (qErr) throw qErr;
      return { rows: data || [], total: count || 0 };
    },
    [projectFilter, envFilter, branchFilter, statusFilter, page]
  );

  const rows = runsResp?.rows || [];
  const totalCount = runsResp?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const branches = useMemo(() => {
    const set = new Set(rows.map((r) => r.git_branch).filter(Boolean));
    return Array.from(set).sort();
  }, [rows]);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold text-on-surface">Quality Check Runs</h1>
          <p className="text-sm text-muted mt-0.5">
            Click any run to view a plain-English summary, top issues, screen speed, and downloadable report
          </p>
        </div>
        <span className="inline-flex items-center px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
          {totalCount} runs
        </span>
      </header>

      {/* Filters */}
      <section className="bg-surface-container border border-outline rounded-xl p-4 shadow-xs flex flex-wrap items-center gap-3">
        <CustomSelect
          ariaLabel="Filter by Project"
          value={projectFilter}
          onChange={(val) => {
            setProjectFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Projects' },
            ...(projects || []).map((p) => ({ value: p.id, label: p.name })),
          ]}
          className="min-w-[160px]"
        />

        <CustomSelect
          ariaLabel="Filter by Environment"
          value={envFilter}
          onChange={(val) => {
            setEnvFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Environments' },
            ...['Dev', 'Beta', 'Staging', 'Prod'].map((env) => ({ value: env, label: env })),
          ]}
          className="min-w-[165px]"
        />

        <CustomSelect
          ariaLabel="Filter by Branch"
          value={branchFilter}
          onChange={(val) => {
            setBranchFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Branches' },
            ...branches.map((b) => ({ value: b, label: b })),
          ]}
          className="min-w-[155px]"
        />

        <CustomSelect
          ariaLabel="Filter by Status"
          value={statusFilter}
          onChange={(val) => {
            setStatusFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Outcomes' },
            { value: 'passed', label: 'All Passed' },
            { value: 'failed', label: 'Has Failures' },
          ]}
          className="min-w-[155px]"
        />
      </section>

      {error && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {/* Table */}
      <section className="bg-surface-container border border-outline rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                <th className="py-3 px-4">Run Summary</th>
                <th className="py-3 px-4">App Version</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Passed / Failed</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Time Taken</th>
                <th className="py-3 px-4 text-right">Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    Loading test runs…
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    No test runs recorded yet.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="hover:bg-surface/60 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-on-surface">{r.run_label || 'Test Run'}</div>
                      <div className="text-xs text-muted">
                        {r.project?.name || 'Project'} · {r.environment}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-on-surface-variant">
                      <div>{r.build_version || '—'}</div>
                      <div className="text-muted">{r.git_branch || '—'}</div>
                    </td>
                    <td className="py-3 px-4 text-xs text-on-surface-variant">
                      {formatShortDate(r.executed_at)}
                    </td>
                    <td className="py-3 px-4 text-xs tabular-nums">
                      <div>
                        <span className="font-semibold text-success">{r.passed} Passed</span>
                        <span className="mx-1 text-muted">/</span>
                        <span className={r.failed > 0 ? 'font-semibold text-error' : 'text-muted'}>
                          {r.failed} Failed
                        </span>
                        {r.blocked > 0 && (
                          <span className="ml-1.5 text-amber-700">({r.blocked} Blocked)</span>
                        )}
                      </div>
                      {Number(r.retested_passed_count ?? r.review_summary?.retested_passed_count ?? 0) > 0 && (
                        <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-green-50 border border-green-200 text-[11px] font-semibold text-success">
                          Re-tested &amp; Passed:{' '}
                          {Number(r.retested_passed_count ?? r.review_summary?.retested_passed_count ?? 0)}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap gap-1">
                        {r.new_bugs_count > 0 && (
                          <ClassificationBadge type="New Bug" />
                        )}
                        {r.existing_issues_count > 0 && (
                          <ClassificationBadge type="Existing Known Issue" />
                        )}
                        {r.new_bugs_count === 0 && r.existing_issues_count === 0 && (
                          <span className="text-xs text-muted">Clean</span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-on-surface-variant tabular-nums">
                      {formatDurationMs(r.duration_ms)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <Link
                        to={`/test-runs/${r.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Inspect
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t border-outline text-xs text-muted">
          <span>
            Page {page + 1} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-outline disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-outline disabled:opacity-40 cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
