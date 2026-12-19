import { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Eye,
  ExternalLink,
  MessageSquarePlus,
  X,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Upload,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getSignedScreenshotUrl, supabase } from '../lib/supabase';
import {
  formatAgeFromIso,
  formatShortDate,
  sanitizeExternalUrl,
  useDebounce,
} from '../lib/security';
import { parseBugGuidance } from '../lib/humanizeQa';
import { useDedupedQuery, getFriendlyErrorMessage } from '../hooks/useSupabaseQuery';
import { BugStatusBadge, SeverityBadge } from '../components/StatusBadges';
import CustomSelect from '../components/CustomSelect';

const PAGE_SIZE = 25;
const ALL_STATUSES = ['Open', 'In Progress', 'Ready for Retest', 'Verified / Closed'];
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

export default function BugsPage() {
  const { profile, role } = useAuth();
  const isDeveloper = role === 'developer';
  const isManagement = role === 'management';
  const isQcStaff = role === 'admin' || role === 'qc_engineer';

  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 300);
  const [statusFilter, setStatusFilter] = useState('all');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [projectFilter, setProjectFilter] = useState('all');
  const [page, setPage] = useState(0);

  const [selectedBugId, setSelectedBugId] = useState(null);
  const [bugDetail, setBugDetail] = useState(null);
  const [comments, setComments] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [signedImages, setSignedImages] = useState([]);
  const [zoomedImg, setZoomedImg] = useState(null);
  const [uploadingShot, setUploadingShot] = useState(false);
  const [confirmRemovePath, setConfirmRemovePath] = useState(null);
  const [removingShotPath, setRemovingShotPath] = useState(null);
  const [noteInput, setNoteInput] = useState('');
  const [savingAction, setSavingAction] = useState(false);
  const [actionError, setActionError] = useState('');

  const { data: projects } = useDedupedQuery(
    'bugs:projects',
    async () => {
      const { data } = await supabase.from('projects').select('id, name').order('name');
      return data || [];
    },
    []
  );

  const {
    data: bugsResp,
    setData: setBugsResp,
    loading,
    error,
    refetch,
  } = useDedupedQuery(
    `bugs:list:${projectFilter}:${statusFilter}:${severityFilter}:${debouncedSearch}:${page}`,
    async () => {
      let query = supabase
        .from('bugs')
        .select(
          'id, project_id, bug_key, title, severity, status, staging_url, build_version, reopen_count, screenshot_paths, first_seen_at, updated_at, module:modules(name), screen:screens(name), project:projects(name)',
          { count: 'exact' }
        )
        .order('first_seen_at', { ascending: false })
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);

      if (projectFilter !== 'all') query = query.eq('project_id', projectFilter);
      if (statusFilter !== 'all') query = query.eq('status', statusFilter);
      if (severityFilter !== 'all') query = query.eq('severity', severityFilter);
      if (debouncedSearch.trim()) {
        const term = debouncedSearch.trim();
        query = query.or(`bug_key.ilike.%${term}%,title.ilike.%${term}%`);
      }

      const { data, count, error: qErr } = await query;
      if (qErr) throw qErr;
      return { rows: data || [], total: count || 0 };
    },
    [projectFilter, statusFilter, severityFilter, debouncedSearch, page]
  );

  const rows = bugsResp?.rows || [];
  const totalCount = bugsResp?.total || 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  // Load bug details, plain-English guidance, screenshots, and comments only when Inspect opens
  useEffect(() => {
    if (!selectedBugId || !supabase) {
      setBugDetail(null);
      setComments([]);
      setSignedImages([]);
      setConfirmRemovePath(null);
      setRemovingShotPath(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    setActionError('');
    setConfirmRemovePath(null);
    setRemovingShotPath(null);

    const extendedSelect =
      'id, project_id, bug_key, tc_id, category, test_type, priority, severity, title, scenario, preconditions, test_steps, expected_result, actual_result, description, repro_steps, staging_url, git_branch, build_version, status, reopen_count, screenshot_paths, first_seen_at, updated_at, module:modules(name), screen:screens(name), project:projects(name), test_case:test_cases(test_code, scenario, test_type, priority, preconditions, test_steps, expected_result), test_result:test_results(error_message)';
    const legacySelect =
      'id, project_id, bug_key, category, severity, title, description, repro_steps, staging_url, git_branch, build_version, status, reopen_count, screenshot_paths, first_seen_at, updated_at, module:modules(name), screen:screens(name), project:projects(name)';

    const fetchBugDetail = async () => {
      const first = await supabase.from('bugs').select(extendedSelect).eq('id', selectedBugId).single();
      if (first.error && /column|does not exist|schema cache/i.test(first.error.message)) {
        return supabase.from('bugs').select(legacySelect).eq('id', selectedBugId).single();
      }
      return first;
    };

    Promise.all([
      fetchBugDetail(),
      supabase
        .from('bug_comments')
        .select('id, author_role, body, created_at, author:user_profiles(full_name, email)')
        .eq('bug_id', selectedBugId)
        .order('created_at', { ascending: true }),
    ])
      .then(async ([bugRes, commentsRes]) => {
        if (!active) return;
        if (bugRes.error) {
          setActionError(
            getFriendlyErrorMessage(
              bugRes.error,
              "We couldn't load the details for this bug. Please close and reopen it."
            )
          );
          setDetailLoading(false);
          return;
        }
        const detail = bugRes.data;
        setBugDetail(detail);
        setComments(commentsRes.data || []);

        const paths = Array.isArray(detail?.screenshot_paths) ? detail.screenshot_paths : [];
        if (paths.length > 0) {
          const entries = await Promise.all(
            paths.map(async (p) => {
              const url = await getSignedScreenshotUrl(p, 180);
              return url ? { path: p, url } : null;
            })
          );
          if (active) setSignedImages(entries.filter(Boolean));
        } else {
          setSignedImages([]);
        }
        setDetailLoading(false);
      })
      .catch((err) => {
        if (active) {
          setActionError(
            getFriendlyErrorMessage(
              err,
              "We couldn't load the details for this bug. Please close and reopen it."
            )
          );
          setDetailLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [selectedBugId]);

  const guidance = useMemo(() => (bugDetail ? parseBugGuidance(bugDetail) : null), [bugDetail]);

  const statusOptionsForUser = useMemo(() => {
    if (isDeveloper) return ['In Progress', 'Ready for Retest'];
    if (isQcStaff) return ALL_STATUSES;
    return [];
  }, [isDeveloper, isQcStaff]);

  async function handleUploadScreenshot(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !bugDetail || !isQcStaff) return;
    setActionError('');

    if (!ALLOWED_MIME.has(file.type)) {
      setActionError('Please upload a PNG, JPG, or WebP screenshot.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setActionError('Screenshot must be 5 MB or smaller.');
      return;
    }

    setUploadingShot(true);
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || 'png';
      const objectPath = `${bugDetail.project_id}/bugs/${bugDetail.bug_key.toLowerCase()}-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage
        .from('qc-screenshots')
        .upload(objectPath, file, { contentType: file.type, upsert: true });
      if (upErr) throw upErr;

      const nextPaths = [...(Array.isArray(bugDetail.screenshot_paths) ? bugDetail.screenshot_paths : []), objectPath];
      const { error: dbErr } = await supabase
        .from('bugs')
        .update({ screenshot_paths: nextPaths })
        .eq('id', bugDetail.id);
      if (dbErr) throw dbErr;

      const signed = await getSignedScreenshotUrl(objectPath, 180);
      setBugDetail((prev) => (prev ? { ...prev, screenshot_paths: nextPaths } : prev));
      if (signed) setSignedImages((prev) => [...prev, { path: objectPath, url: signed }]);
      setBugsResp((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.id === bugDetail.id ? { ...r, screenshot_paths: nextPaths } : r
              ),
            }
          : prev
      );
      refetch();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(
          err,
          "Couldn't upload your screenshot. Please try again with a PNG, JPG, or WebP under 5 MB."
        )
      );
    } finally {
      setUploadingShot(false);
    }
  }

  async function handleRemoveScreenshot(pathToRemove) {
    if (!bugDetail || !isQcStaff || !pathToRemove) return;
    setActionError('');
    setRemovingShotPath(pathToRemove);
    try {
      const currentPaths = Array.isArray(bugDetail.screenshot_paths)
        ? bugDetail.screenshot_paths
        : [];
      const nextPaths = currentPaths.filter((p) => p !== pathToRemove);

      const { error: dbErr } = await supabase
        .from('bugs')
        .update({ screenshot_paths: nextPaths })
        .eq('id', bugDetail.id);
      if (dbErr) throw dbErr;

      if (!/^https?:\/\//i.test(pathToRemove)) {
        const { error: storageErr } = await supabase.storage
          .from('qc-screenshots')
          .remove([pathToRemove]);
        if (storageErr) {
          console.warn('Storage delete warning:', storageErr.message);
        }
      }

      setBugDetail((prev) => (prev ? { ...prev, screenshot_paths: nextPaths } : prev));
      setSignedImages((prev) => prev.filter((item) => item.path !== pathToRemove));
      setBugsResp((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) =>
                r.id === bugDetail.id ? { ...r, screenshot_paths: nextPaths } : r
              ),
            }
          : prev
      );
      setConfirmRemovePath(null);
      refetch();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(
          err,
          "Couldn't remove this screenshot right now. Please try again."
        )
      );
    } finally {
      setRemovingShotPath(null);
    }
  }

  async function handleStatusChange(nextStatus) {
    if (!bugDetail || isManagement) return;
    if (isDeveloper && !['In Progress', 'Ready for Retest'].includes(nextStatus)) return;

    const prevStatus = bugDetail.status;
    setActionError('');
    setSavingAction(true);

    setBugDetail((prev) => (prev ? { ...prev, status: nextStatus } : prev));
    setBugsResp((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) => (r.id === bugDetail.id ? { ...r, status: nextStatus } : r)),
          }
        : prev
    );

    try {
      if (isDeveloper) {
        const { error: rpcErr } = await supabase.rpc('developer_update_bug', {
          p_bug_id: bugDetail.id,
          p_status: nextStatus,
          p_note: null,
        });
        if (rpcErr) throw rpcErr;
      } else {
        const updatePayload = {
          status: nextStatus,
          ...(nextStatus === 'Verified / Closed' ? { verified_by: profile?.id || null } : {}),
        };
        const { error: updErr } = await supabase
          .from('bugs')
          .update(updatePayload)
          .eq('id', bugDetail.id);
        if (updErr) throw updErr;
      }
      refetch();
    } catch (err) {
      setBugDetail((prev) => (prev ? { ...prev, status: prevStatus } : prev));
      setBugsResp((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) => (r.id === bugDetail.id ? { ...r, status: prevStatus } : r)),
            }
          : prev
      );
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't update the bug status. Please try again.")
      );
    } finally {
      setSavingAction(false);
    }
  }

  async function handlePostNote(e) {
    e.preventDefault();
    const text = noteInput.trim();
    if (!text || !bugDetail || isManagement) return;

    setActionError('');
    const optimisticNote = {
      id: `temp-${Date.now()}`,
      author_role: role,
      body: text,
      created_at: new Date().toISOString(),
      author: { full_name: profile?.full_name || 'You', email: profile?.email || '' },
    };

    setComments((prev) => [...prev, optimisticNote]);
    setNoteInput('');

    try {
      const { data, error: insErr } = await supabase
        .from('bug_comments')
        .insert({
          bug_id: bugDetail.id,
          project_id: bugDetail.project_id,
          body: text,
        })
        .select('id, author_role, body, created_at, author:user_profiles(full_name, email)')
        .single();
      if (insErr) throw insErr;
      setComments((prev) => prev.map((c) => (c.id === optimisticNote.id ? data : c)));
    } catch (err) {
      setComments((prev) => prev.filter((c) => c.id !== optimisticNote.id));
      setNoteInput(text);
      setActionError(getFriendlyErrorMessage(err, "Couldn't post your note. Please try again."));
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold text-on-surface">Bugs &amp; Issues</h1>
          <p className="text-sm text-muted mt-0.5">
            {isDeveloper
              ? 'Issues assigned to your projects — inspect the screen, fix the issue, and mark Ready for Retest'
              : 'Plain-English bug list with screenshots, expected behavior, and fix status'}
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
          {totalCount} issues
        </span>
      </header>

      {/* Filter Bar */}
      <section className="bg-surface-container border border-outline rounded-xl p-4 shadow-xs flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(0);
            }}
            placeholder="Search by bug ID, screen, or title..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
          />
        </div>

        <CustomSelect
          ariaLabel="Filter by Status"
          value={statusFilter}
          onChange={(val) => {
            setStatusFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Statuses' },
            ...ALL_STATUSES.map((s) => ({ value: s, label: s })),
          ]}
          className="min-w-[155px]"
        />

        <CustomSelect
          ariaLabel="Filter by Priority"
          value={severityFilter}
          onChange={(val) => {
            setSeverityFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Priorities' },
            ...['Critical', 'High', 'Medium', 'Low'].map((s) => ({ value: s, label: s })),
          ]}
          className="min-w-[145px]"
        />

        <CustomSelect
          ariaLabel="Filter by Product"
          value={projectFilter}
          onChange={(val) => {
            setProjectFilter(val);
            setPage(0);
          }}
          options={[
            { value: 'all', label: 'All Products' },
            ...(projects || []).map((p) => ({ value: p.id, label: p.name })),
          ]}
          className="min-w-[160px]"
        />
      </section>

      {error && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
          {error}
        </div>
      )}

      {/* Bugs Table */}
      <section className="bg-surface-container border border-outline rounded-xl shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-surface-container-low border-b border-outline text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                <th className="py-3 px-4">Issue &amp; ID</th>
                <th className="py-3 px-4">Where (Area / Screen)</th>
                <th className="py-3 px-4">Priority</th>
                <th className="py-3 px-4">App Version</th>
                <th className="py-3 px-4">Open For</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    Loading issues…
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-muted">
                    No issues match the current filters.
                  </td>
                </tr>
              ) : (
                rows.map((b) => {
                  const hasShot = Array.isArray(b.screenshot_paths) && b.screenshot_paths.length > 0;
                  return (
                    <tr key={b.id} className="hover:bg-surface/60 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-muted">{b.bug_key}</span>
                            {hasShot && (
                              <span
                                title="Includes screenshot"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-primary-tint text-[10px] font-semibold text-amber-800 border border-primary/40"
                              >
                                <ImageIcon className="w-3 h-3" />
                                Screenshot
                              </span>
                            )}
                          </div>
                          <span className="font-medium text-on-surface">{b.title}</span>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-on-surface-variant">
                        <div className="font-medium text-on-surface">{b.module?.name || 'General'}</div>
                        <div className="text-muted">
                          {b.screen?.name || b.project?.name || '—'}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <SeverityBadge severity={b.severity} />
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-on-surface-variant">
                        {b.build_version || '—'}
                      </td>
                      <td className="py-3 px-4 text-xs tabular-nums text-on-surface-variant">
                        {formatAgeFromIso(b.first_seen_at)}
                        {b.reopen_count > 0 && ` · Returned ${b.reopen_count}×`}
                      </td>
                      <td className="py-3 px-4">
                        <BugStatusBadge status={b.status} />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedBugId(b.id)}
                          aria-label={`Inspect ${b.bug_key}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-xs font-semibold cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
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

      {/* Bug Inspect Modal */}
      {selectedBugId && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-3xl bg-surface-container border border-outline rounded-2xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden">
            <div className="flex items-start justify-between px-6 py-4 border-b border-outline">
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-surface-variant">
                    {bugDetail?.bug_key || 'Loading…'}
                  </span>
                  {guidance?.tcId && guidance.tcId !== bugDetail?.bug_key && (
                    <span className="font-mono text-xs px-2 py-0.5 rounded bg-blue-50 text-info border border-blue-200">
                      TC: {guidance.tcId}
                    </span>
                  )}
                  {guidance?.testType && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant border border-outline">
                      {guidance.testType}
                    </span>
                  )}
                  {bugDetail && <SeverityBadge severity={guidance?.priority || bugDetail.severity} />}
                  {bugDetail && <BugStatusBadge status={bugDetail.status} />}
                </div>
                <h2 className="font-headline text-lg font-bold text-on-surface">
                  {bugDetail?.title || 'Loading issue details…'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBugId(null)}
                aria-label="Close issue modal"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-5">
              {detailLoading ? (
                <p className="text-sm text-muted">Loading details and screenshots…</p>
              ) : (
                bugDetail &&
                guidance && (
                  <>
                    {/* Beginner-Friendly Complete 10-Field Bug Breakdown */}
                    <section className="rounded-xl bg-surface border border-outline p-4 text-xs flex flex-col gap-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted block">TC ID</span>
                          <span className="font-mono font-semibold text-on-surface">{guidance.tcId}</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted block">Project</span>
                          <span className="font-semibold text-on-surface">{guidance.projectName}</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted block">Module</span>
                          <span className="font-semibold text-on-surface">{guidance.moduleName}</span>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted block">Type / Priority</span>
                          <span className="font-semibold text-on-surface">{guidance.testType} · {guidance.priority}</span>
                        </div>
                      </div>
                      <div className="border-t border-outline pt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 block">Scenario</span>
                          <p className="font-semibold text-on-surface text-sm mt-0.5">{guidance.scenario}</p>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                          <span>Version: {bugDetail.build_version || '—'}</span>
                          {sanitizeExternalUrl(bugDetail.staging_url) && (
                            <a
                              href={sanitizeExternalUrl(bugDetail.staging_url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-info hover:underline font-medium"
                            >
                              Open App <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </section>

                    {/* Preconditions & Step-by-Step Test Steps */}
                    <section className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                      <div className="rounded-xl bg-surface border border-outline p-4">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-muted block mb-1">
                          Preconditions (Before You Start)
                        </span>
                        <p className="text-on-surface text-xs leading-relaxed whitespace-pre-wrap">
                          {guidance.preconditions}
                        </p>
                      </div>

                      <div className="rounded-xl bg-surface border border-outline p-4">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-info block mb-1">
                          Test Steps (How to Reproduce)
                        </span>
                        <p className="text-on-surface text-xs leading-relaxed whitespace-pre-wrap">
                          {guidance.testSteps}
                        </p>
                      </div>
                    </section>

                    {/* Expected vs Plain-English Actual Result + How to Fix */}
                    <section className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                      <div className="rounded-xl bg-green-50/70 border border-green-200 p-4">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-success block mb-1">
                          Expected Result
                        </span>
                        <p className="text-on-surface text-xs leading-relaxed whitespace-pre-wrap">
                          {guidance.expected}
                        </p>
                      </div>

                      <div className="rounded-xl bg-error-tint/60 border border-error/20 p-4">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-error block mb-1">
                          Actual Result (Plain English)
                        </span>
                        <p className="text-on-surface text-xs leading-relaxed whitespace-pre-wrap">
                          {guidance.actualResult}
                        </p>
                      </div>

                      <div className="sm:col-span-2 rounded-xl bg-primary-tint border border-primary/40 p-4">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-amber-900 block mb-1">
                          What Needs to Be Fixed
                        </span>
                        <p className="text-on-surface text-xs leading-relaxed whitespace-pre-wrap">
                          {guidance.whatToDo}
                        </p>
                      </div>

                      {guidance.rawError && (
                        <details className="sm:col-span-2 rounded-xl border border-outline bg-surface-container-low px-4 py-3 text-xs">
                          <summary className="cursor-pointer font-semibold text-on-surface-variant select-none hover:text-on-surface">
                            Technical Details / Raw Error
                          </summary>
                          <pre className="mt-2.5 max-h-48 overflow-auto rounded-lg bg-surface border border-outline p-3 font-mono text-[11px] text-on-surface-variant whitespace-pre-wrap break-words">
                            {guidance.rawError}
                          </pre>
                        </details>
                      )}
                    </section>

                    {/* Prominent Screenshot Section */}
                    <section className="rounded-xl border border-outline bg-surface p-4 flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <ImageIcon className="w-4 h-4 text-on-surface" />
                          <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface">
                            Screen Screenshot ({signedImages.length})
                          </h3>
                        </div>
                        {isQcStaff && (
                          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-xs font-semibold cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            {uploadingShot ? 'Uploading…' : 'Upload Screenshot'}
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              onChange={handleUploadScreenshot}
                              disabled={uploadingShot}
                              className="hidden"
                            />
                          </label>
                        )}
                      </div>

                      {signedImages.length > 0 ? (
                        <div className="grid grid-cols-1 gap-3">
                          {signedImages.map((item, idx) => {
                            const isConfirming = confirmRemovePath === item.path;
                            const isRemoving = removingShotPath === item.path;
                            return (
                              <div
                                key={item.path}
                                className="group relative rounded-xl overflow-hidden border border-outline bg-white"
                              >
                                <button
                                  type="button"
                                  onClick={() => setZoomedImg(item.url)}
                                  className="block w-full cursor-zoom-in text-left"
                                >
                                  <img
                                    src={item.url}
                                    alt={`Screen reference ${idx + 1}`}
                                    loading="lazy"
                                    className="w-full max-h-72 object-contain"
                                  />
                                  <span className="absolute bottom-2 right-2 px-2 py-1 rounded bg-black/70 text-white text-[10px] font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                                    Click to zoom
                                  </span>
                                </button>

                                {isQcStaff && (
                                  <div className="absolute top-2 right-2 z-10 flex items-center gap-1.5">
                                    {isConfirming ? (
                                      <div className="inline-flex items-center gap-1.5 rounded-lg bg-white/95 backdrop-blur-xs border border-error/30 shadow-md px-2.5 py-1 text-[11px]">
                                        <span className="font-semibold text-error">Remove?</span>
                                        <button
                                          type="button"
                                          disabled={isRemoving}
                                          onClick={() => handleRemoveScreenshot(item.path)}
                                          className="px-2 py-0.5 rounded bg-error text-white font-semibold hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                                        >
                                          {isRemoving ? 'Removing…' : 'Confirm'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isRemoving}
                                          onClick={() => setConfirmRemovePath(null)}
                                          className="px-1.5 py-0.5 rounded bg-surface-variant text-on-surface-variant hover:bg-outline font-medium cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRemovePath(item.path)}
                                        aria-label={`Remove screenshot ${idx + 1}`}
                                        title="Remove screenshot"
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/95 hover:bg-error hover:text-white text-error border border-error/25 shadow-sm text-[11px] font-semibold transition-colors cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>Remove</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="rounded-lg border border-dashed border-outline-strong bg-surface-container py-6 px-4 text-center text-xs text-muted">
                          No screenshot attached yet.
                          {isQcStaff && ' Use "Upload Screenshot" above to add one for developers.'}
                        </div>
                      )}
                    </section>

                    {/* Status Selector */}
                    {!isManagement && (
                      <section className="flex flex-wrap items-center justify-between gap-3 bg-surface-container-low border border-outline rounded-xl p-4">
                        <div>
                          <p className="text-xs font-semibold text-on-surface">
                            {isDeveloper
                              ? 'Update Your Progress'
                              : 'Update Issue Status'}
                          </p>
                          <p className="text-xs text-muted">
                            {isDeveloper
                              ? 'Move to "In Progress" while fixing, and "Ready for Retest" when fixed.'
                              : 'Only QC/Admin can mark an issue Verified / Closed or reopen it.'}
                          </p>
                        </div>
                        <CustomSelect
                          ariaLabel="Update bug status"
                          disabled={
                            savingAction || (isDeveloper && bugDetail.status === 'Verified / Closed')
                          }
                          value={bugDetail.status}
                          onChange={(val) => handleStatusChange(val)}
                          options={[
                            ...(isDeveloper && !statusOptionsForUser.includes(bugDetail.status)
                              ? [{ value: bugDetail.status, label: bugDetail.status, disabled: true }]
                              : []),
                            ...statusOptionsForUser.map((s) => ({ value: s, label: s })),
                          ]}
                          className="min-w-[180px]"
                        />
                      </section>
                    )}

                    {/* Threaded Activity & Notes */}
                    <section className="flex flex-col gap-3">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-muted">
                        Team Notes &amp; Updates ({comments.length})
                      </h3>
                      <div className="flex flex-col gap-2 max-h-48 overflow-y-auto">
                        {comments.length === 0 ? (
                          <p className="text-xs text-muted">No updates posted yet.</p>
                        ) : (
                          comments.map((c) => (
                            <div
                              key={c.id}
                              className="rounded-lg border border-outline bg-surface p-3 text-xs"
                            >
                              <div className="flex items-center justify-between mb-1">
                                <span className="font-semibold text-on-surface">
                                  {c.author?.full_name || c.author?.email || 'Team Member'}{' '}
                                  <span className="ml-1 px-1.5 py-0.5 rounded bg-surface-variant font-mono text-[10px] uppercase">
                                    {c.author_role}
                                  </span>
                                </span>
                                <span className="text-muted">{formatShortDate(c.created_at)}</span>
                              </div>
                              <p className="whitespace-pre-wrap text-on-surface-variant">{c.body}</p>
                            </div>
                          ))
                        )}
                      </div>

                      {!isManagement && (
                        <form onSubmit={handlePostNote} className="flex flex-col gap-2 pt-1">
                          <textarea
                            rows={2}
                            value={noteInput}
                            onChange={(e) => setNoteInput(e.target.value)}
                            placeholder="Share what was fixed, any questions, or retest notes..."
                            className="w-full px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
                          />
                          <div className="flex justify-end">
                            <button
                              type="submit"
                              disabled={!noteInput.trim()}
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              <MessageSquarePlus className="w-3.5 h-3.5" />
                              Post Update
                            </button>
                          </div>
                        </form>
                      )}
                    </section>

                    {actionError && (
                      <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                        {actionError}
                      </p>
                    )}
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Screenshot Lightbox */}
      {zoomedImg && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomedImg(null)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6 cursor-zoom-out"
        >
          <img
            src={zoomedImg}
            alt="Zoomed screen screenshot"
            className="max-w-full max-h-[90vh] rounded-xl shadow-2xl object-contain bg-white"
          />
        </div>
      )}
    </div>
  );
}
