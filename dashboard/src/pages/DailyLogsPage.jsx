import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Plus,
  Download,
  ChevronDown,
  Search,
  Trash2,
  X,
  Pencil,
  Save,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { useDebounce } from '../lib/security';
import { useDedupedQuery, getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import CustomSelect from '../components/CustomSelect';
import Pagination from '../components/Pagination';
import TableSkeleton from '../components/TableSkeleton';

export default function DailyLogsPage() {
  const { profile, role } = useAuth();
  const canEdit = role === 'admin' || role === 'qc_engineer';

  const [projectFilter, setProjectFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [expandedIds, setExpandedIds] = useState(() => new Set());
  const initializedExpandRef = useRef(false);

  const [editingLogId, setEditingLogId] = useState(null);
  const [editDraft, setEditDraft] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [taskProjectId, setTaskProjectId] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [savingTask, setSavingTask] = useState(false);
  const [taskError, setTaskError] = useState('');

  const { data: projects } = useDedupedQuery(
    'daily:projects',
    async () => {
      const { data } = await supabase.from('projects').select('id, name').order('name');
      return data || [];
    },
    []
  );

  const projectMap = useMemo(() => {
    const map = new Map();
    for (const p of projects || []) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const projectFilterOptions = useMemo(
    () => [
      { value: 'all', label: 'All Projects' },
      ...(projects || []).map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects]
  );

  const taskProjectOptions = useMemo(
    () => [
      { value: '', label: 'General / Multi-Project' },
      ...(projects || []).map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects]
  );

  const { data: logs, setData: setLogs, loading, error, refetch } = useDedupedQuery(
    'daily:logs',
    async () => {
      const { data, error: qErr } = await supabase
        .from('daily_work_logs')
        .select(
          'id, project_id, projects_touched, log_date, status, build_version, git_branch, summary, project_accomplishments, off_chat_tasks, new_tests_added_count, bugs_logged_count, bugs_verified_count, tests_ran_count, projects_worked_count, spec_files_generated_count, learning, blockers, next_day_plan, author:user_profiles(full_name, email)'
        )
        .order('log_date', { ascending: false })
        .limit(60);
      if (qErr) throw qErr;
      return data || [];
    },
    []
  );
  const showLoading = useDelayedLoading(loading);

  // Expand only the most recent entry once on initial load so every entry (including the first) can be collapsed freely
  useEffect(() => {
    if (!initializedExpandRef.current && Array.isArray(logs) && logs.length > 0) {
      initializedExpandRef.current = true;
      setExpandedIds(new Set([logs[0].id]));
    }
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase();
    return (logs || []).filter((log) => {
      if (projectFilter !== 'all') {
        const touched = Array.isArray(log.projects_touched) ? log.projects_touched : [];
        if (log.project_id !== projectFilter && !touched.includes(projectFilter)) {
          return false;
        }
      }
      if (!term) return true;
      const haystack = [
        log.summary,
        log.blockers,
        log.next_day_plan,
        JSON.stringify(log.off_chat_tasks || []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [logs, projectFilter, debouncedSearch]);

  const totalLogPages = Math.max(1, Math.ceil(filteredLogs.length / Math.max(1, pageSize)));
  const safePage = Math.min(page, totalLogPages);
  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredLogs.slice(start, start + pageSize);
  }, [filteredLogs, safePage, pageSize]);

  function toggleExpand(id) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function startEditingLog(log) {
    if (!canEdit) return;
    const touchedIds = Array.isArray(log.projects_touched) ? log.projects_touched : [];
    const normalizedOffChat = (Array.isArray(log.off_chat_tasks) ? log.off_chat_tasks : []).map(
      (item, idx) => ({
        _key: `${log.id}-${idx}-${item?.task_id || idx}`,
        task_id: item?.task_id || null,
        project_id: item?.project_id || '',
        project_name:
          item?.project_name || (item?.project_id ? projectMap.get(item.project_id) || '' : ''),
        description: typeof item === 'string' ? item : item?.description || '',
        source_space: item?.source_space || null,
        added_at: item?.added_at || item?.addedAt || null,
      })
    );
    setEditingLogId(log.id);
    setEditError('');
    setEditDraft({
      summary: log.summary || '',
      tests_ran_count: String(log.tests_ran_count ?? 0),
      projects_worked_count: String(log.projects_worked_count ?? touchedIds.length ?? 0),
      spec_files_generated_count: String(log.spec_files_generated_count ?? 0),
      off_chat_tasks: normalizedOffChat,
      blockers: log.blockers || '',
      next_day_plan: log.next_day_plan || '',
    });
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(log.id);
      return next;
    });
  }

  function updateEditOffChatRow(rowKey, patch) {
    setEditDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        off_chat_tasks: prev.off_chat_tasks.map((row) =>
          row._key === rowKey ? { ...row, ...patch } : row
        ),
      };
    });
  }

  function removeEditOffChatRow(rowKey) {
    setEditDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        off_chat_tasks: prev.off_chat_tasks.filter((row) => row._key !== rowKey),
      };
    });
  }

  function addEditOffChatRow() {
    setEditDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        off_chat_tasks: [
          ...prev.off_chat_tasks,
          {
            _key: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            task_id: null,
            project_id: '',
            project_name: '',
            description: '',
            source_space: null,
            added_at: new Date().toISOString(),
          },
        ],
      };
    });
  }

  function getDuplicateOffChatKeys(rows) {
    const seenTaskIds = new Map();
    const seenDescs = new Map();
    const dupKeys = new Set();

    for (const row of rows || []) {
      if (row.task_id) {
        if (seenTaskIds.has(row.task_id)) {
          dupKeys.add(row._key);
          dupKeys.add(seenTaskIds.get(row.task_id));
        } else {
          seenTaskIds.set(row.task_id, row._key);
        }
      }
      const normDesc = String(row.description || '').trim().toLowerCase();
      if (normDesc) {
        if (seenDescs.has(normDesc)) {
          dupKeys.add(row._key);
          dupKeys.add(seenDescs.get(normDesc));
        } else {
          seenDescs.set(normDesc, row._key);
        }
      }
    }
    return dupKeys;
  }

  function cancelEditingLog() {
    setEditingLogId(null);
    setEditDraft(null);
    setEditError('');
  }

  async function handleSaveLogEdit(logId) {
    if (!canEdit || !editDraft || !logId) return;
    setSavingEdit(true);
    setEditError('');

    const cleanedOffChat = (editDraft.off_chat_tasks || [])
      .map((row) => {
        const desc = String(row.description || '').trim();
        if (!desc) return null;
        const projId = row.project_id || null;
        const projName = projId ? projectMap.get(projId) || row.project_name || '' : '';
        return {
          ...(row.task_id ? { task_id: row.task_id } : {}),
          project_id: projId,
          project_name: projName,
          description: desc,
          ...(row.source_space ? { source_space: row.source_space } : {}),
          added_at: row.added_at || new Date().toISOString(),
        };
      })
      .filter(Boolean);

    const payload = {
      summary: editDraft.summary.trim(),
      tests_ran_count: Math.max(0, Number.parseInt(editDraft.tests_ran_count, 10) || 0),
      projects_worked_count: Math.max(0, Number.parseInt(editDraft.projects_worked_count, 10) || 0),
      spec_files_generated_count: Math.max(
        0,
        Number.parseInt(editDraft.spec_files_generated_count, 10) || 0
      ),
      off_chat_tasks: cleanedOffChat,
      blockers: (editDraft.blockers || '').trim(),
      next_day_plan: (editDraft.next_day_plan || '').trim(),
    };

    try {
      const { error: updErr } = await supabase
        .from('daily_work_logs')
        .update(payload)
        .eq('id', logId);
      if (updErr) throw updErr;

      setLogs((prev) =>
        Array.isArray(prev)
          ? prev.map((item) => (item.id === logId ? { ...item, ...payload } : item))
          : prev
      );
      setEditingLogId(null);
      setEditDraft(null);
      refetch();
    } catch (err) {
      setEditError(getFriendlyErrorMessage(err, "Couldn't save your changes. Please try again."));
    } finally {
      setSavingEdit(false);
    }
  }

  function downloadLog(log) {
    const lines = [
      `# Daily Accomplishment Summary — ${log.log_date}`,
      `QC Engineer: ${log.author?.full_name || log.author?.email || 'QC Team'}`,
      `Status: ${log.status}`,
      '',
      `## Executive Summary`,
      log.summary || '—',
      '',
      `## Auto-Captured QC Metrics`,
      `- Number of Tests Ran: ${log.tests_ran_count ?? 0}`,
      `- Number of Projects Worked On: ${log.projects_worked_count ?? (Array.isArray(log.projects_touched) ? log.projects_touched.length : 0)}`,
      `- Number of Test Case Spec Files Generated: ${log.spec_files_generated_count ?? 0}`,
      '',
      `## Off-Chat Tasks`,
      ...(Array.isArray(log.off_chat_tasks) && log.off_chat_tasks.length > 0
        ? log.off_chat_tasks.map((t) => `- ${t.description || t}`)
        : ['- None']),
      '',
      `## Blockers`,
      log.blockers || 'None',
      '',
      `## Next-Day Plan`,
      log.next_day_plan || '—',
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `daily-qc-log-${log.log_date}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleSaveOffChatTask(e) {
    e.preventDefault();
    if (!canEdit || !taskDescription.trim() || !profile?.id) return;
    setSavingTask(true);
    setTaskError('');

    const today = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const existing = (logs || []).find((l) => l.log_date === today);
    const prevTasks = Array.isArray(existing?.off_chat_tasks) ? existing.off_chat_tasks : [];
    const projName = taskProjectId ? projectMap.get(taskProjectId) || '' : '';
    const nextTasks = [
      ...prevTasks,
      {
        project_id: taskProjectId || null,
        project_name: projName,
        description: taskDescription.trim(),
        added_at: new Date().toISOString(),
      },
    ];

    const prevTouched = Array.isArray(existing?.projects_touched) ? existing.projects_touched : [];
    const nextTouched = taskProjectId
      ? Array.from(new Set([...prevTouched, taskProjectId]))
      : prevTouched;

    try {
      const { error: upsertErr } = await supabase.from('daily_work_logs').upsert(
        {
          log_date: today,
          logged_by: profile.id,
          project_id: existing?.project_id || taskProjectId || null,
          projects_touched: nextTouched,
          status: existing?.status || 'Published',
          summary: existing?.summary || 'Daily QC work log',
          off_chat_tasks: nextTasks,
        },
        { onConflict: 'log_date,logged_by' }
      );
      if (upsertErr) throw upsertErr;
      setTaskDescription('');
      setModalOpen(false);
      refetch();
    } catch (err) {
      setTaskError(getFriendlyErrorMessage(err, "Couldn't save this task. Please try again."));
    } finally {
      setSavingTask(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold text-on-surface">Daily Work Logs</h1>
          <p className="text-sm text-muted mt-0.5">
            Daily Antigravity + Playwright execution summaries, defect counts, and off-chat tasks
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
          <span className="w-2 h-2 rounded-full bg-success inline-block" />
          {filteredLogs.length} daily logs shown
        </span>
      </header>

      {/* Filter & Action Bar */}
      <section className="bg-surface-container border border-outline rounded-xl p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1 min-w-0">
          <CustomSelect
            ariaLabel="Filter by Project"
            value={projectFilter}
            onChange={(val) => {
              setProjectFilter(val);
              setPage(1);
            }}
            options={projectFilterOptions}
            className="min-w-[170px]"
          />

          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search summaries, specs, or deliverables..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
            />
          </div>
        </div>

        {canEdit && (
          <button
            type="button"
            onClick={() => setModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Log Off-Chat Task
          </button>
        )}
      </section>

      {error && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {/* Daily Log Cards */}
      <section className="flex flex-col gap-4">
        {showLoading || (loading && filteredLogs.length === 0) ? (
          <div className="bg-surface-container border border-outline rounded-2xl p-4">
            <TableSkeleton rows={4} label="Loading daily work logs…" />
          </div>
        ) : filteredLogs.length === 0 ? (
          <div className="bg-surface-container border border-outline rounded-2xl p-8 text-center text-sm text-muted">
            No daily work logs found yet. Say &ldquo;wrap up for the day&rdquo; or use{' '}
            <code className="font-mono">npm run daily:log</code>.
          </div>
        ) : (
          paginatedLogs.map((log) => {
            const isEditing = editingLogId === log.id && editDraft !== null;
            const isExpanded = isEditing || expandedIds.has(log.id);
            const touchedIds = Array.isArray(log.projects_touched) ? log.projects_touched : [];
            const touchedNames = touchedIds.map((id) => projectMap.get(id)).filter(Boolean);
            const offChat = Array.isArray(log.off_chat_tasks) ? log.off_chat_tasks : [];

            return (
              <article
                key={log.id}
                className={`bg-surface-container border rounded-2xl p-6 shadow-xs flex flex-col gap-5 transition-colors ${
                  isEditing ? 'border-primary-hover ring-1 ring-primary/30' : 'border-outline'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-outline pb-4">
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-headline text-lg font-bold text-on-surface">
                        Daily Accomplishment Summary —
                      </h2>
                      <span className="px-2.5 py-0.5 rounded bg-surface-variant border border-outline font-mono text-xs tabular-nums">
                        {log.log_date}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      <span>
                        QC Engineer:{' '}
                        <strong className="text-on-surface">
                          {log.author?.full_name || log.author?.email || 'QC Team'}
                        </strong>
                      </span>
                      {touchedNames.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="inline-flex flex-wrap items-center gap-1">
                            Projects Touched:
                            {touchedNames.map((n) => (
                              <span
                                key={n}
                                className="px-2 py-0.5 rounded bg-surface-variant font-mono text-[11px] text-on-surface"
                              >
                                {n}
                              </span>
                            ))}
                          </span>
                        </>
                      )}
                      <span>·</span>
                      <span className="px-2 py-0.5 rounded-full bg-success text-white text-[11px] font-semibold">
                        {log.status || 'Published'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canEdit &&
                      (isEditing ? (
                        <>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => handleSaveLogEdit(log.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-60 cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            {savingEdit ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={cancelEditingLog}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-outline-strong hover:bg-surface-variant text-xs font-medium text-on-surface-variant disabled:opacity-60 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEditingLog(log)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      ))}
                    <button
                      type="button"
                      onClick={() => downloadLog(log)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                    <button
                      type="button"
                      disabled={isEditing}
                      aria-expanded={isExpanded}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleExpand(log.id);
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface-variant disabled:opacity-50 cursor-pointer"
                    >
                      <span>{isExpanded ? 'Collapse' : 'Expand'}</span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform duration-200 ${
                          isExpanded ? 'rotate-180' : ''
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {isEditing && editError && (
                  <div className="rounded-lg bg-error-tint border border-error/20 px-3.5 py-2 text-xs text-error">
                    {editError}
                  </div>
                )}

                <div>
                  <h3 className="text-sm font-semibold text-on-surface mb-1.5">Executive Summary</h3>
                  {isEditing ? (
                    <textarea
                      rows={3}
                      value={editDraft.summary}
                      onChange={(e) =>
                        setEditDraft((prev) => ({ ...prev, summary: e.target.value }))
                      }
                      placeholder="Summarize today's QC executions, specs authored, and findings..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-outline-strong bg-surface text-sm text-on-surface focus:border-primary-hover focus:outline-none leading-relaxed"
                    />
                  ) : (
                    <p className="border-l-2 border-primary pl-4 text-sm text-on-surface-variant whitespace-pre-wrap">
                      {log.summary || 'No summary recorded.'}
                    </p>
                  )}
                </div>

                {isExpanded && (
                  <div className="flex flex-col gap-5">
                    <div>
                      <h3 className="text-sm font-semibold text-on-surface mb-2">
                        Auto-Captured QC Metrics
                      </h3>
                      <div className="overflow-x-auto rounded-xl border border-outline">
                        <table className="w-full text-left border-collapse text-sm">
                          <thead>
                            <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase">
                              <th className="py-2.5 px-4">Metric</th>
                              <th className="py-2.5 px-4">Count / Value</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-outline tabular-nums">
                            <tr>
                              <td className="py-2.5 px-4 text-on-surface-variant">
                                Number of Tests Ran
                              </td>
                              <td className="py-2.5 px-4 font-semibold">
                                {isEditing ? (
                                  <input
                                    type="number"
                                    min="0"
                                    aria-label="Number of Tests Ran"
                                    value={editDraft.tests_ran_count}
                                    onChange={(e) =>
                                      setEditDraft((prev) => ({
                                        ...prev,
                                        tests_ran_count: e.target.value,
                                      }))
                                    }
                                    className="w-28 px-2.5 py-1 rounded-lg border border-outline-strong bg-surface text-sm font-semibold tabular-nums focus:border-primary-hover focus:outline-none"
                                  />
                                ) : (
                                  log.tests_ran_count ?? 0
                                )}
                              </td>
                            </tr>
                            <tr>
                              <td className="py-2.5 px-4 text-on-surface-variant">
                                Number of Projects Worked On
                              </td>
                              <td className="py-2.5 px-4 font-semibold">
                                {isEditing ? (
                                  <input
                                    type="number"
                                    min="0"
                                    aria-label="Number of Projects Worked On"
                                    value={editDraft.projects_worked_count}
                                    onChange={(e) =>
                                      setEditDraft((prev) => ({
                                        ...prev,
                                        projects_worked_count: e.target.value,
                                      }))
                                    }
                                    className="w-28 px-2.5 py-1 rounded-lg border border-outline-strong bg-surface text-sm font-semibold tabular-nums focus:border-primary-hover focus:outline-none"
                                  />
                                ) : (
                                  log.projects_worked_count ?? touchedIds.length ?? 0
                                )}
                              </td>
                            </tr>
                            <tr>
                              <td className="py-2.5 px-4 text-on-surface-variant">
                                Number of Test Case Spec Files Generated
                              </td>
                              <td className="py-2.5 px-4 font-semibold">
                                {isEditing ? (
                                  <input
                                    type="number"
                                    min="0"
                                    aria-label="Number of Test Case Spec Files Generated"
                                    value={editDraft.spec_files_generated_count}
                                    onChange={(e) =>
                                      setEditDraft((prev) => ({
                                        ...prev,
                                        spec_files_generated_count: e.target.value,
                                      }))
                                    }
                                    className="w-28 px-2.5 py-1 rounded-lg border border-outline-strong bg-surface text-sm font-semibold tabular-nums focus:border-primary-hover focus:outline-none"
                                  />
                                ) : (
                                  log.spec_files_generated_count ?? 0
                                )}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {(isEditing || offChat.length > 0) && (() => {
                      const dupKeys = isEditing
                        ? getDuplicateOffChatKeys(editDraft.off_chat_tasks)
                        : new Set();
                      return (
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                            <h3 className="text-sm font-semibold text-on-surface">
                              Off-Chat Tasks &amp; Ad-Hoc Verifications
                            </h3>
                            {isEditing && (
                              <button
                                type="button"
                                onClick={addEditOffChatRow}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface-variant hover:bg-outline text-xs font-semibold text-on-surface cursor-pointer"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                Add Task
                              </button>
                            )}
                          </div>

                          {isEditing ? (
                            <div className="flex flex-col gap-2">
                              {dupKeys.size > 0 && (
                                <div className="flex items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                                  <span>
                                    Duplicate task detected (matching task ID or identical
                                    description). Remove duplicates before saving.
                                  </span>
                                </div>
                              )}

                              {editDraft.off_chat_tasks.length === 0 ? (
                                <p className="text-xs text-muted italic py-2">
                                  No off-chat tasks recorded. Click &ldquo;Add Task&rdquo; to add
                                  one manually.
                                </p>
                              ) : (
                                editDraft.off_chat_tasks.map((row) => {
                                  const isDup = dupKeys.has(row._key);
                                  return (
                                    <div
                                      key={row._key}
                                      className={`flex flex-col sm:flex-row sm:items-center gap-2 p-2.5 rounded-xl border ${
                                        isDup
                                          ? 'bg-amber-50/70 border-amber-300'
                                          : 'bg-surface border-outline'
                                      }`}
                                    >
                                      <CustomSelect
                                        size="sm"
                                        ariaLabel="Off-chat task project"
                                        value={row.project_id}
                                        onChange={(val) =>
                                          updateEditOffChatRow(row._key, {
                                            project_id: val,
                                            project_name: val ? projectMap.get(val) || '' : '',
                                          })
                                        }
                                        options={taskProjectOptions}
                                        className="sm:w-[190px] shrink-0"
                                      />
                                      <input
                                        type="text"
                                        value={row.description}
                                        onChange={(e) =>
                                          updateEditOffChatRow(row._key, {
                                            description: e.target.value,
                                          })
                                        }
                                        placeholder="Describe the off-chat task or verification..."
                                        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => removeEditOffChatRow(row._key)}
                                        title="Remove task row"
                                        aria-label="Remove task row"
                                        className="self-end sm:self-center p-1.5 rounded-lg border border-outline hover:bg-error-tint hover:text-error hover:border-error/30 text-on-surface-variant shrink-0 cursor-pointer"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          ) : (
                            <ul className="list-disc pl-5 text-sm text-on-surface-variant space-y-1">
                              {offChat.map((t, i) => (
                                <li key={t?.task_id || i}>
                                  {t.project_name && (
                                    <span className="font-semibold text-on-surface">
                                      [{t.project_name}]{' '}
                                    </span>
                                  )}
                                  {t.description || String(t)}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}

                    {(isEditing || log.blockers || log.next_day_plan) && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                        <div className="rounded-xl bg-surface p-3.5 border border-outline">
                          <span className="text-xs font-semibold uppercase text-muted block mb-1.5">
                            Blockers
                          </span>
                          {isEditing ? (
                            <textarea
                              rows={3}
                              value={editDraft.blockers}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, blockers: e.target.value }))
                              }
                              placeholder="List any blockers or failures awaiting developer review..."
                              className="w-full px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                            />
                          ) : (
                            <p className="text-on-surface-variant whitespace-pre-wrap">
                              {log.blockers || 'None'}
                            </p>
                          )}
                        </div>
                        <div className="rounded-xl bg-surface p-3.5 border border-outline">
                          <span className="text-xs font-semibold uppercase text-muted block mb-1.5">
                            Next-Day Plan
                          </span>
                          {isEditing ? (
                            <textarea
                              rows={3}
                              value={editDraft.next_day_plan}
                              onChange={(e) =>
                                setEditDraft((prev) => ({ ...prev, next_day_plan: e.target.value }))
                              }
                              placeholder="Outline priorities for tomorrow..."
                              className="w-full px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                            />
                          ) : (
                            <p className="text-on-surface-variant whitespace-pre-wrap">
                              {log.next_day_plan || '—'}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}

        {!loading && (
          <div className="bg-surface-container border border-outline rounded-2xl overflow-hidden shadow-xs">
            <Pagination
              currentPage={safePage}
              totalItems={filteredLogs.length}
              pageSize={pageSize}
              pageSizeOptions={[5, 10, 20, 50]}
              itemLabel="logs"
              onPageChange={setPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          </div>
        )}
      </section>

      {/* Log Off-Chat Task Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-lg bg-surface-container border border-outline rounded-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-outline pb-3 mb-4">
              <h2 className="font-headline text-lg font-bold text-on-surface">Log Off-Chat Task</h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveOffChatTask} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">Project</span>
                <CustomSelect
                  ariaLabel="Project"
                  value={taskProjectId}
                  onChange={setTaskProjectId}
                  options={taskProjectOptions}
                  className="w-full"
                />
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">
                  Task or Blocker Description
                </span>
                <textarea
                  rows={3}
                  required
                  value={taskDescription}
                  onChange={(e) => setTaskDescription(e.target.value)}
                  placeholder="Manual regression check, staging walkthrough, or requirement alignment..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
                />
              </label>

              {taskError && (
                <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                  {taskError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-outline-strong text-sm font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingTask}
                  className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingTask ? 'Saving…' : 'Save Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
