import { useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Clock,
  ExternalLink,
  GripVertical,
  Inbox,
  Kanban,
  LayoutList,
  Lock,
  MessageSquare,
  PauseCircle,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import {
  formatAgeFromIso,
  formatShortDate,
  sanitizeExternalUrl,
  useDebounce,
} from '../lib/security';
import { getFriendlyErrorMessage, useDedupedQuery } from '../hooks/useSupabaseQuery';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import CustomSelect from '../components/CustomSelect';
import Pagination from '../components/Pagination';
import TableSkeleton from '../components/TableSkeleton';

const PRIORITY_OPTIONS = [
  { value: 'Critical', label: 'Critical' },
  { value: 'High', label: 'High' },
  { value: 'Medium', label: 'Medium' },
  { value: 'Low', label: 'Low' },
];

const TASK_STATUS_FILTER_OPTIONS = [
  { value: 'active', label: 'Active (Excl. Done)' },
  { value: 'To Do', label: 'To Do' },
  { value: 'In Progress', label: 'In Progress' },
  { value: 'On Hold / Waiting for Data', label: 'On Hold / Waiting for Data' },
  { value: 'Done', label: 'Done' },
  { value: 'all', label: 'All Statuses' },
];

const TASK_COLUMN_OPTIONS = [
  { value: 'To Do', label: 'To Do' },
  { value: 'In Progress', label: 'In Progress' },
  { value: 'On Hold / Waiting for Data', label: 'On Hold / Waiting for Data' },
  { value: 'Done', label: 'Done' },
];

const KANBAN_COLUMNS = [
  {
    key: 'To Do',
    label: 'To Do',
    dotClass: 'bg-on-surface-variant',
    countClass: 'bg-surface-container border border-outline text-on-surface-variant',
  },
  {
    key: 'In Progress',
    label: 'In Progress',
    dotClass: 'bg-primary',
    countClass: 'bg-primary-tint border border-primary/50 text-on-surface',
  },
  {
    key: 'On Hold / Waiting for Data',
    label: 'On Hold / Waiting for Data',
    dotClass: 'bg-amber-600',
    countClass: 'bg-amber-50 border border-amber-200 text-amber-800',
  },
  {
    key: 'Done',
    label: 'Done',
    dotClass: 'bg-success',
    countClass: 'bg-surface-container border border-outline text-success',
  },
];

const VIEW_MODE_STORAGE_KEY = 'qc-hub:tasks-view-mode';

function readInitialViewMode() {
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return saved === 'list' || saved === 'kanban' ? saved : 'kanban';
  } catch {
    return 'kanban';
  }
}

const PRIORITY_BADGE_STYLES = {
  Critical: 'bg-error-tint text-error border border-error/25',
  High: 'bg-amber-50 text-amber-800 border border-amber-300/70',
  Medium: 'bg-surface-variant text-on-surface-variant border border-outline',
  Low: 'bg-surface text-muted border border-outline',
};

function notifyDraftCountChanged() {
  window.dispatchEvent(new Event('qc-hub:drafts-updated'));
}

export default function TasksDraftsPage() {
  const { profile, role } = useAuth();
  const canManage = role === 'admin' || role === 'qc_engineer';

  // Draft inline edits keyed by draft.id
  const [draftEdits, setDraftEdits] = useState({});
  const [busyDraftId, setBusyDraftId] = useState(null);
  const [showReviewedDrafts, setShowReviewedDrafts] = useState(false);

  // Task filters & view mode
  const [viewMode, setViewMode] = useState(readInitialViewMode);
  const [statusFilter, setStatusFilter] = useState('active');
  const [projectFilter, setProjectFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebounce(searchInput, 250);
  const [listPage, setListPage] = useState(1);
  const [listPageSize, setListPageSize] = useState(10);

  // Drag-and-drop state
  const [draggedTaskId, setDraggedTaskId] = useState(null);
  const [dragOverColumn, setDragOverColumn] = useState(null);
  const wasDraggingRef = useRef(false);

  // Task Detail / Edit modal (opened by clicking a Kanban card body)
  const [detailTaskId, setDetailTaskId] = useState(null);
  const [detailForm, setDetailForm] = useState(null);
  const [savingDetail, setSavingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');

  function handleSetViewMode(nextMode) {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage errors (private browsing / quota)
    }
  }

  // Task inline editing / deletion / busy state
  const [busyTaskId, setBusyTaskId] = useState(null);
  const [editingTaskId, setEditingTaskId] = useState(null);
  const [taskEditForm, setTaskEditForm] = useState(null);
  const [confirmDeleteTaskId, setConfirmDeleteTaskId] = useState(null);

  // Manual "+ New Task" modal
  const [newTaskModalOpen, setNewTaskModalOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskProjectId, setNewTaskProjectId] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState('Medium');
  const [newTaskNotes, setNewTaskNotes] = useState('');
  const [savingNewTask, setSavingNewTask] = useState(false);
  const [newTaskError, setNewTaskError] = useState('');

  // Page-level feedback banners
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  const { data: projects } = useDedupedQuery(
    'tasks:projects',
    async () => {
      const { data, error } = await supabase.from('projects').select('id, name').order('name');
      if (error) throw error;
      return data || [];
    },
    [],
    canManage
  );

  const {
    data: drafts,
    loading: draftsLoading,
    error: draftsError,
    refetch: refetchDrafts,
  } = useDedupedQuery(
    'tasks:drafts',
    async () => {
      const { data, error } = await supabase
        .from('task_drafts')
        .select(
          'id, project_id, source, source_space_name, source_url, sender_name, raw_message, suggested_title, classification_reason, source_sent_at, status, promoted_task_id, reviewed_at'
        )
        .order('source_sent_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      return data || [];
    },
    [],
    canManage
  );

  const {
    data: tasks,
    setData: setTasks,
    loading: tasksLoading,
    error: tasksError,
    refetch: refetchTasks,
  } = useDedupedQuery(
    'tasks:qc_tasks',
    async () => {
      const { data, error } = await supabase
        .from('qc_tasks')
        .select(
          'id, project_id, source_draft_id, title, notes, source_space_name, source_url, sender_name, priority, status, due_date, completed_at, logged_to_daily_log_id, logged_to_daily_log_date, created_at, updated_at'
        )
        .order('created_at', { ascending: false })
        .limit(150);
      if (error) throw error;
      return data || [];
    },
    [],
    canManage
  );

  const showDraftsLoading = useDelayedLoading(draftsLoading);
  const showTasksLoading = useDelayedLoading(tasksLoading);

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

  const projectSelectOptions = useMemo(
    () => [
      { value: '', label: 'General / Multi-Project' },
      ...(projects || []).map((p) => ({ value: p.id, label: p.name })),
    ],
    [projects]
  );

  const pendingDrafts = useMemo(
    () => (drafts || []).filter((d) => d.status === 'draft'),
    [drafts]
  );

  const reviewedDrafts = useMemo(
    () => (drafts || []).filter((d) => d.status !== 'draft').slice(0, 20),
    [drafts]
  );

  const activeTasksCount = useMemo(
    () => (tasks || []).filter((t) => t.status !== 'Done').length,
    [tasks]
  );

  const doneTodayCount = useMemo(() => {
    const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    return (tasks || []).filter(
      (t) =>
        t.status === 'Done' &&
        (t.logged_to_daily_log_date === todayIst ||
          (t.completed_at &&
            new Date(Date.parse(t.completed_at) + 5.5 * 3600 * 1000).toISOString().slice(0, 10) ===
              todayIst))
    ).length;
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase();
    return (tasks || []).filter((task) => {
      if (viewMode === 'list' && statusFilter === 'active' && task.status === 'Done') return false;
      if (statusFilter !== 'active' && statusFilter !== 'all' && task.status !== statusFilter) {
        return false;
      }
      if (projectFilter !== 'all' && task.project_id !== projectFilter) return false;
      if (!term) return true;
      const projName = task.project_id ? projectMap.get(task.project_id) || '' : '';
      const haystack = [
        task.title,
        task.notes,
        task.source_space_name,
        task.sender_name,
        projName,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [tasks, viewMode, statusFilter, projectFilter, debouncedSearch, projectMap]);

  const kanbanColumnsData = useMemo(
    () =>
      KANBAN_COLUMNS.map((col) => ({
        ...col,
        tasks: filteredTasks.filter((t) => t.status === col.key),
      })),
    [filteredTasks]
  );

  const totalTaskPages = Math.max(1, Math.ceil(filteredTasks.length / Math.max(1, listPageSize)));
  const safeListPage = Math.min(listPage, totalTaskPages);
  const paginatedListTasks = useMemo(() => {
    const start = (safeListPage - 1) * listPageSize;
    return filteredTasks.slice(start, start + listPageSize);
  }, [filteredTasks, safeListPage, listPageSize]);

  function getDraftField(draft) {
    const overrides = draftEdits[draft.id];
    return {
      title: overrides?.title ?? draft.suggested_title ?? '',
      projectId: overrides?.projectId ?? draft.project_id ?? '',
      priority: overrides?.priority ?? 'Medium',
    };
  }

  function updateDraftField(draftId, patch) {
    setDraftEdits((prev) => ({
      ...prev,
      [draftId]: { ...(prev[draftId] || {}), ...patch },
    }));
  }

  async function handlePromoteDraft(draft) {
    if (!canManage || !draft?.id) return;
    const fields = getDraftField(draft);
    const trimmedTitle = fields.title.trim();
    if (!trimmedTitle) {
      setActionError('Please enter a task title before adding it to your task list.');
      return;
    }

    setBusyDraftId(draft.id);
    setActionError('');
    setActionNotice('');

    try {
      const { error } = await supabase.rpc('promote_task_draft', {
        p_draft_id: draft.id,
        p_title: trimmedTitle,
        p_project_id: fields.projectId || null,
        p_priority: fields.priority || 'Medium',
        p_notes: null,
      });
      if (error) throw error;

      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[draft.id];
        return next;
      });
      setActionNotice(`Added "${trimmedTitle}" to Active QC Tasks.`);
      await Promise.all([refetchDrafts(), refetchTasks()]);
      notifyDraftCountChanged();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't add this draft to your task list. Please try again.")
      );
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleDiscardDraft(draft) {
    if (!canManage || !draft?.id) return;
    setBusyDraftId(draft.id);
    setActionError('');
    setActionNotice('');

    try {
      const { error } = await supabase
        .from('task_drafts')
        .update({
          status: 'discarded',
          reviewed_at: new Date().toISOString(),
        })
        .eq('id', draft.id);
      if (error) throw error;

      setActionNotice(
        `Discarded "${draft.suggested_title}". It won't reappear on future Google Chat syncs.`
      );
      await refetchDrafts();
      notifyDraftCountChanged();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't discard this draft right now. Please try again.")
      );
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleCreateManualTask(e) {
    e.preventDefault();
    if (!canManage || !profile?.id || !newTaskTitle.trim()) return;
    setSavingNewTask(true);
    setNewTaskError('');
    setActionError('');
    setActionNotice('');

    try {
      const { error } = await supabase.from('qc_tasks').insert({
        owner_user_id: profile.id,
        project_id: newTaskProjectId || null,
        title: newTaskTitle.trim(),
        notes: newTaskNotes.trim(),
        priority: newTaskPriority || 'Medium',
        status: 'To Do',
      });
      if (error) throw error;

      const createdTitle = newTaskTitle.trim();
      setNewTaskTitle('');
      setNewTaskProjectId('');
      setNewTaskPriority('Medium');
      setNewTaskNotes('');
      setNewTaskModalOpen(false);
      setActionNotice(`Added "${createdTitle}" to Active QC Tasks.`);
      await refetchTasks();
    } catch (err) {
      setNewTaskError(
        getFriendlyErrorMessage(err, "Couldn't create this task. Please try again.")
      );
    } finally {
      setSavingNewTask(false);
    }
  }

  async function handleTaskStatusChange(task, nextStatus) {
    if (!canManage || !task?.id || task.status === nextStatus) return;

    const prevTasks = Array.isArray(tasks) ? tasks : [];
    const nowIso = new Date().toISOString();

    // Optimistic UI update so the card moves immediately
    setTasks((current) =>
      Array.isArray(current)
        ? current.map((item) =>
            item.id === task.id
              ? {
                  ...item,
                  status: nextStatus,
                  completed_at: nextStatus === 'Done' ? item.completed_at || nowIso : item.completed_at,
                }
              : item
          )
        : current
    );

    setBusyTaskId(task.id);
    setActionError('');
    setActionNotice('');

    try {
      if (nextStatus === 'Done') {
        const { data: completedTask, error } = await supabase.rpc('complete_qc_task', {
          p_task_id: task.id,
        });
        if (error) throw error;

        if (completedTask) {
          setTasks((current) =>
            Array.isArray(current)
              ? current.map((item) =>
                  item.id === task.id ? { ...item, ...completedTask } : item
                )
              : current
          );
        }

        if (task.logged_to_daily_log_date) {
          setActionNotice(
            `Marked "${task.title}" Done. Its original Daily Log entry (${task.logged_to_daily_log_date}) was left unchanged.`
          );
        } else {
          const logDate = completedTask?.logged_to_daily_log_date || 'today';
          setActionNotice(`Marked "${task.title}" Done and logged it to Daily Log (${logDate}).`);
        }
      } else {
        const { error } = await supabase
          .from('qc_tasks')
          .update({ status: nextStatus })
          .eq('id', task.id);
        if (error) throw error;

        if (task.logged_to_daily_log_date) {
          setActionNotice(
            `Moved "${task.title}" back to ${nextStatus}. Its Daily Log entry (${task.logged_to_daily_log_date}) remains untouched.`
          );
        } else {
          setActionNotice(`Moved "${task.title}" to ${nextStatus}.`);
        }
      }

      await refetchTasks();
    } catch (err) {
      // Revert optimistic move on failure
      setTasks(prevTasks);
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't update this task's status. Please try again.")
      );
    } finally {
      setBusyTaskId(null);
    }
  }

  function handleCardDragStart(e, task) {
    wasDraggingRef.current = true;
    setDraggedTaskId(task.id);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', task.id);
    }
  }

  function handleCardDragEnd() {
    setDraggedTaskId(null);
    setDragOverColumn(null);
    setTimeout(() => {
      wasDraggingRef.current = false;
    }, 50);
  }

  function openTaskDetailModal(task) {
    if (!task?.id) return;
    setDetailTaskId(task.id);
    setDetailError('');
    setDetailForm({
      title: task.title || '',
      projectId: task.project_id || '',
      priority: task.priority || 'Medium',
      status: task.status || 'To Do',
      notes: task.notes || '',
    });
  }

  function closeTaskDetailModal() {
    setDetailTaskId(null);
    setDetailForm(null);
    setDetailError('');
  }

  const detailTask = useMemo(
    () => (detailTaskId ? (tasks || []).find((t) => t.id === detailTaskId) || null : null),
    [detailTaskId, tasks]
  );

  async function handleSaveDetailModal(e) {
    e.preventDefault();
    if (!canManage || !detailTask || !detailForm) return;
    const isLogged = Boolean(detailTask.logged_to_daily_log_date);
    const trimmedTitle = detailForm.title.trim();
    const nextStatus = detailForm.status || detailTask.status;
    const statusChanged = nextStatus !== detailTask.status;

    if (!isLogged && !trimmedTitle) {
      setDetailError('Task title cannot be empty.');
      return;
    }

    setSavingDetail(true);
    setDetailError('');
    setActionError('');
    setActionNotice('');

    const payload = isLogged
      ? {
          priority: detailForm.priority || 'Medium',
          notes: detailForm.notes.trim(),
          ...(nextStatus !== 'Done' ? { status: nextStatus } : {}),
        }
      : {
          title: trimmedTitle,
          project_id: detailForm.projectId || null,
          priority: detailForm.priority || 'Medium',
          notes: detailForm.notes.trim(),
          ...(nextStatus !== 'Done' ? { status: nextStatus } : {}),
        };

    try {
      const { error } = await supabase.from('qc_tasks').update(payload).eq('id', detailTask.id);
      if (error) throw error;

      let notice = 'Saved task changes.';
      if (statusChanged && nextStatus === 'Done') {
        const { data: completedTask, error: rpcErr } = await supabase.rpc('complete_qc_task', {
          p_task_id: detailTask.id,
        });
        if (rpcErr) throw rpcErr;
        if (detailTask.logged_to_daily_log_date) {
          notice = `Saved changes and marked "${trimmedTitle || detailTask.title}" Done.`;
        } else {
          const logDate = completedTask?.logged_to_daily_log_date || 'today';
          notice = `Saved changes, marked Done, and logged to Daily Log (${logDate}).`;
        }
      }

      setActionNotice(notice);
      closeTaskDetailModal();
      await refetchTasks();
    } catch (err) {
      setDetailError(
        getFriendlyErrorMessage(err, "Couldn't save your task changes. Please try again.")
      );
    } finally {
      setSavingDetail(false);
    }
  }

  function handleColumnDragOver(e, columnKey) {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    if (dragOverColumn !== columnKey) {
      setDragOverColumn(columnKey);
    }
  }

  function handleColumnDragLeave(e, columnKey) {
    if (!e.currentTarget.contains(e.relatedTarget) && dragOverColumn === columnKey) {
      setDragOverColumn(null);
    }
  }

  function handleColumnDrop(e, targetStatus) {
    e.preventDefault();
    const id = draggedTaskId || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
    setDraggedTaskId(null);
    setDragOverColumn(null);
    if (!id) return;
    const targetTask = (tasks || []).find((t) => t.id === id);
    if (targetTask && targetTask.status !== targetStatus) {
      handleTaskStatusChange(targetTask, targetStatus);
    }
  }

  function startEditingTask(task) {
    if (!canManage || !task?.id) return;
    setEditingTaskId(task.id);
    setConfirmDeleteTaskId(null);
    setTaskEditForm({
      title: task.title || '',
      projectId: task.project_id || '',
      priority: task.priority || 'Medium',
      status: task.status || 'To Do',
      notes: task.notes || '',
      isLockedToLog: Boolean(task.logged_to_daily_log_date),
    });
  }

  function cancelEditingTask() {
    setEditingTaskId(null);
    setTaskEditForm(null);
  }

  async function handleSaveTaskEdit(task) {
    if (!canManage || !taskEditForm || !task?.id) return;
    const isLogged = Boolean(task.logged_to_daily_log_date);
    const trimmedTitle = taskEditForm.title.trim();
    const nextStatus = taskEditForm.status || task.status;
    const statusChanged = nextStatus !== task.status;

    if (!isLogged && !trimmedTitle) {
      setActionError('Task title cannot be empty.');
      return;
    }

    setBusyTaskId(task.id);
    setActionError('');
    setActionNotice('');

    // Once logged to a Daily Work Log, prevent silently mutating the logged title/project out of sync
    const payload = isLogged
      ? {
          priority: taskEditForm.priority || 'Medium',
          notes: taskEditForm.notes.trim(),
          ...(nextStatus !== 'Done' ? { status: nextStatus } : {}),
        }
      : {
          title: trimmedTitle,
          project_id: taskEditForm.projectId || null,
          priority: taskEditForm.priority || 'Medium',
          notes: taskEditForm.notes.trim(),
          ...(nextStatus !== 'Done' ? { status: nextStatus } : {}),
        };

    try {
      const { error } = await supabase.from('qc_tasks').update(payload).eq('id', task.id);
      if (error) throw error;

      let notice = 'Saved task changes.';
      if (statusChanged && nextStatus === 'Done') {
        const { data: completedTask, error: rpcErr } = await supabase.rpc('complete_qc_task', {
          p_task_id: task.id,
        });
        if (rpcErr) throw rpcErr;
        if (task.logged_to_daily_log_date) {
          notice = `Saved changes and marked "${trimmedTitle || task.title}" Done.`;
        } else {
          const logDate = completedTask?.logged_to_daily_log_date || 'today';
          notice = `Saved changes, marked Done, and logged to Daily Log (${logDate}).`;
        }
      }

      setEditingTaskId(null);
      setTaskEditForm(null);
      setActionNotice(notice);
      await refetchTasks();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't save your task changes. Please try again.")
      );
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleDeleteTask(task) {
    if (!canManage || !task?.id || task.logged_to_daily_log_date) return;
    setBusyTaskId(task.id);
    setActionError('');
    setActionNotice('');

    try {
      const { error } = await supabase.from('qc_tasks').delete().eq('id', task.id);
      if (error) throw error;

      setConfirmDeleteTaskId(null);
      setActionNotice(`Removed task "${task.title}".`);
      await refetchTasks();
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't remove this task. Please try again.")
      );
    } finally {
      setBusyTaskId(null);
    }
  }

  async function handleRefreshAll() {
    setActionError('');
    await Promise.all([refetchDrafts(), refetchTasks()]);
    notifyDraftCountChanged();
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-headline text-2xl font-bold text-on-surface">Tasks &amp; Drafts</h1>
          <p className="text-sm text-muted mt-0.5">
            Review Google Chat @mention drafts privately, manage active QC tasks, and auto-log
            completed work to Daily Logs
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
            <span
              className={`w-2 h-2 rounded-full inline-block ${
                pendingDrafts.length > 0 ? 'bg-primary-hover' : 'bg-outline-strong'
              }`}
            />
            {pendingDrafts.length} pending drafts
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
            <span className="w-2 h-2 rounded-full bg-amber-500 inline-block" />
            {activeTasksCount} active tasks
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-surface-container border border-outline text-xs font-medium text-on-surface-variant tabular-nums">
            <span className="w-2 h-2 rounded-full bg-success inline-block" />
            {doneTodayCount} done today
          </span>
          <button
            type="button"
            onClick={handleRefreshAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline bg-surface-container hover:bg-surface-variant text-xs font-medium text-on-surface cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setNewTaskModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            New Task
          </button>
        </div>
      </header>

      {(actionError || draftsError || tasksError) && (
        <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error flex items-center justify-between gap-3">
          <span>{actionError || draftsError || tasksError}</span>
          {actionError && (
            <button
              type="button"
              onClick={() => setActionError('')}
              aria-label="Dismiss error"
              className="p-1 rounded hover:bg-error/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {actionNotice && (
        <div className="rounded-xl bg-success/10 border border-success/30 px-4 py-3 text-sm text-on-surface flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
            {actionNotice}
          </span>
          <button
            type="button"
            onClick={() => setActionNotice('')}
            aria-label="Dismiss message"
            className="p-1 rounded text-muted hover:text-on-surface cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Section 1: Pending Chat Drafts Inbox */}
      <section className="bg-surface-container border border-outline rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline pb-3">
          <div className="flex items-center gap-2.5">
            <Inbox className="w-5 h-5 text-on-surface" />
            <div>
              <h2 className="font-headline text-lg font-bold text-on-surface">
                Pending Chat Drafts
              </h2>
              <p className="text-xs text-muted">
                Private staging inbox for work Google Chat @mentions — approve to promote or discard
                permanently
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {reviewedDrafts.length > 0 && (
              <button
                type="button"
                onClick={() => setShowReviewedDrafts((v) => !v)}
                className="px-3 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface-variant cursor-pointer"
              >
                {showReviewedDrafts
                  ? 'Hide Recently Reviewed'
                  : `Recently Reviewed (${reviewedDrafts.length})`}
              </button>
            )}
          </div>
        </div>

        {showDraftsLoading || (draftsLoading && pendingDrafts.length === 0) ? (
          <TableSkeleton rows={3} label="Loading pending drafts…" />
        ) : pendingDrafts.length === 0 ? (
          <div className="rounded-xl bg-surface border border-dashed border-outline-strong px-5 py-6 text-center">
            <p className="text-sm font-medium text-on-surface">All caught up — no pending drafts.</p>
            <p className="text-xs text-muted mt-1">
              Run <code className="font-mono">npm run chat:sync</code> from{' '}
              <code className="font-mono">qc-hub/</code> (or say &ldquo;good morning buddy&rdquo;)
              to pull new @mention tasks from your work Google Chat Spaces.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {pendingDrafts.map((draft) => {
              const fields = getDraftField(draft);
              const isBusy = busyDraftId === draft.id;
              const safeUrl = sanitizeExternalUrl(draft.source_url);

              return (
                <article
                  key={draft.id}
                  className="rounded-xl bg-surface border border-outline p-4 flex flex-col gap-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-container border border-outline font-medium text-on-surface">
                        <MessageSquare className="w-3 h-3" />
                        {draft.source_space_name || 'Google Chat'}
                      </span>
                      <span>
                        From{' '}
                        <strong className="text-on-surface">
                          {draft.sender_name || 'Workspace Member'}
                        </strong>
                      </span>
                      <span>·</span>
                      <span title={draft.source_sent_at}>
                        {formatShortDate(draft.source_sent_at)} (
                        {formatAgeFromIso(draft.source_sent_at)} ago)
                      </span>
                    </div>

                    {draft.classification_reason && (
                      <span className="px-2 py-0.5 rounded bg-surface-variant text-[11px] text-on-surface-variant">
                        {draft.classification_reason}
                      </span>
                    )}
                  </div>

                  {/* Editable Draft Title + Project + Priority */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end">
                    <label className="lg:col-span-6 flex flex-col gap-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                        Task Title
                      </span>
                      <input
                        type="text"
                        value={fields.title}
                        disabled={isBusy}
                        onChange={(e) => updateDraftField(draft.id, { title: e.target.value })}
                        placeholder="Edit task title before adding..."
                        className="w-full px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                      />
                    </label>

                    <div className="lg:col-span-3 flex flex-col gap-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                        Project
                      </span>
                      <CustomSelect
                        ariaLabel="Draft Project"
                        value={fields.projectId}
                        onChange={(val) => updateDraftField(draft.id, { projectId: val })}
                        options={projectSelectOptions}
                        className="w-full"
                      />
                    </div>

                    <div className="lg:col-span-3 flex flex-col gap-1">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                        Priority
                      </span>
                      <CustomSelect
                        ariaLabel="Draft Priority"
                        value={fields.priority}
                        onChange={(val) => updateDraftField(draft.id, { priority: val })}
                        options={PRIORITY_OPTIONS}
                        className="w-full"
                      />
                    </div>
                  </div>

                  {/* Collapsible Original Chat Message + Actions */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-3 min-w-0">
                      <details className="text-xs text-on-surface-variant">
                        <summary className="cursor-pointer font-medium text-on-surface hover:underline select-none">
                          Original Chat Message
                        </summary>
                        <p className="mt-2 p-3 rounded-lg bg-surface-container border border-outline whitespace-pre-wrap text-xs text-on-surface-variant max-w-2xl">
                          {draft.raw_message}
                        </p>
                      </details>

                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-on-surface-variant hover:text-on-surface underline underline-offset-2"
                        >
                          Open in Chat
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDiscardDraft(draft)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline-strong hover:bg-error-tint hover:text-error hover:border-error/30 text-xs font-medium text-on-surface-variant disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                        Discard
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handlePromoteDraft(draft)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        <Check className="w-3.5 h-3.5" />
                        {isBusy ? 'Saving…' : 'Add to task list'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
            <div className="rounded-xl border border-outline overflow-hidden mt-1">
              <Pagination
                currentPage={safeListPage}
                totalItems={filteredTasks.length}
                pageSize={listPageSize}
                pageSizeOptions={[10, 20, 50]}
                itemLabel="tasks"
                onPageChange={setListPage}
                onPageSizeChange={(nextSize) => {
                  setListPageSize(nextSize);
                  setListPage(1);
                }}
              />
            </div>
          </div>
        )}

        {/* Recently Reviewed History (Added / Discarded tombstones) */}
        {showReviewedDrafts && reviewedDrafts.length > 0 && (
          <div className="border-t border-outline pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted mb-2.5">
              Recently Reviewed (Deduplicated)
            </h3>
            <div className="flex flex-col gap-1.5">
              {reviewedDrafts.map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface border border-outline text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                        d.status === 'added'
                          ? 'bg-success/15 text-success'
                          : 'bg-surface-variant text-muted'
                      }`}
                    >
                      {d.status}
                    </span>
                    <span className="font-medium text-on-surface truncate">
                      {d.suggested_title}
                    </span>
                    <span className="text-muted shrink-0">· {d.source_space_name}</span>
                  </div>
                  <span className="text-muted tabular-nums shrink-0">
                    {formatShortDate(d.reviewed_at || d.source_sent_at)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Active QC Tasks */}
      <section className="bg-surface-container border border-outline rounded-2xl p-6 shadow-xs flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline pb-4">
          <div>
            <h2 className="font-headline text-lg font-bold text-on-surface">Active QC Tasks</h2>
            <p className="text-xs text-muted">
              Marking a task <strong>Done</strong> automatically logs it into today&rsquo;s Daily
              Work Log under Off-Chat Tasks
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <CustomSelect
              ariaLabel="Filter Tasks by Status"
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val);
                setListPage(1);
              }}
              options={TASK_STATUS_FILTER_OPTIONS}
              className="min-w-[205px]"
            />
            <CustomSelect
              ariaLabel="Filter Tasks by Project"
              value={projectFilter}
              onChange={(val) => {
                setProjectFilter(val);
                setListPage(1);
              }}
              options={projectFilterOptions}
              className="min-w-[170px]"
            />
            <div className="relative min-w-[200px]">
              <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  setListPage(1);
                }}
                placeholder="Search tasks..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm focus:border-primary-hover focus:outline-none"
              />
            </div>

            {/* List / Kanban View Toggle */}
            <div
              role="group"
              aria-label="View mode"
              className="inline-flex items-center p-1 rounded-lg bg-surface-variant border border-outline shrink-0"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => handleSetViewMode('list')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                  viewMode === 'list'
                    ? 'bg-primary text-on-primary font-semibold shadow-2xs'
                    : 'text-on-surface-variant hover:text-on-surface font-medium'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" />
                List
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'kanban'}
                onClick={() => handleSetViewMode('kanban')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                  viewMode === 'kanban'
                    ? 'bg-primary text-on-primary font-semibold shadow-2xs'
                    : 'text-on-surface-variant hover:text-on-surface font-medium'
                }`}
              >
                <Kanban className="w-3.5 h-3.5" />
                Kanban
              </button>
            </div>
          </div>
        </div>

        {showTasksLoading || (tasksLoading && filteredTasks.length === 0) ? (
          <TableSkeleton rows={5} label="Loading tasks…" />
        ) : viewMode === 'kanban' ? (
          <div className="flex gap-4 overflow-x-auto pb-2 items-stretch">
            {kanbanColumnsData.map((col) => {
              const isDropTarget = dragOverColumn === col.key;
              return (
                <div
                  key={col.key}
                  onDragOver={(e) => handleColumnDragOver(e, col.key)}
                  onDragLeave={(e) => handleColumnDragLeave(e, col.key)}
                  onDrop={(e) => handleColumnDrop(e, col.key)}
                  className={`min-w-[265px] flex-1 rounded-xl border p-3 flex flex-col gap-3 min-h-[380px] transition-all ${
                    isDropTarget
                      ? 'bg-primary-tint/50 border-dashed border-primary-hover ring-2 ring-primary/50'
                      : 'bg-surface border-outline'
                  }`}
                >
                  <div className="flex items-center justify-between px-1 pt-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full inline-block ${col.dotClass}`}
                        aria-hidden="true"
                      />
                      <h3 className="font-headline text-sm font-bold text-on-surface">
                        {col.label}
                      </h3>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums ${col.countClass}`}
                    >
                      {col.tasks.length}
                    </span>
                  </div>

                  <div className="flex flex-col gap-2.5 flex-1">
                    {col.tasks.length === 0 ? (
                      <div
                        className={`flex-1 min-h-[220px] rounded-lg border-2 border-dashed flex flex-col items-center justify-center text-center p-4 gap-2 transition-colors ${
                          isDropTarget
                            ? 'border-primary-hover bg-primary-tint/40'
                            : 'border-outline-strong/70 bg-surface-container/60'
                        }`}
                      >
                        <CheckCircle2
                          className={`w-5 h-5 ${
                            col.key === 'Done' ? 'text-success' : 'text-muted'
                          }`}
                        />
                        <p className="text-xs text-on-surface-variant max-w-[200px]">
                          {col.key === 'Done'
                            ? 'Drop a task here to mark Done & auto-log to Daily Logs'
                            : `No tasks in ${col.label}. Drag a card here to move it.`}
                        </p>
                      </div>
                    ) : (
                      col.tasks.map((task) => {
                        const isBusy = busyTaskId === task.id;
                        const isEditing = editingTaskId === task.id && taskEditForm !== null;
                        const isDragging = draggedTaskId === task.id;
                        const isLogged = Boolean(task.logged_to_daily_log_date);
                        const isReopenedAfterLog = isLogged && task.status !== 'Done';
                        const projName = task.project_id ? projectMap.get(task.project_id) : '';
                        const safeUrl = sanitizeExternalUrl(task.source_url);
                        const priorityStyle =
                          PRIORITY_BADGE_STYLES[task.priority] || PRIORITY_BADGE_STYLES.Medium;

                        return (
                          <article
                            key={task.id}
                            draggable={canManage && !isEditing && !isBusy}
                            onDragStart={(e) => handleCardDragStart(e, task)}
                            onDragEnd={handleCardDragEnd}
                            onClick={() => {
                              if (isEditing || wasDraggingRef.current) return;
                              openTaskDetailModal(task);
                            }}
                            className={`bg-surface-container border rounded-xl p-3 flex flex-col gap-2.5 transition-all ${
                              isDragging ? 'opacity-50 scale-[0.99]' : ''
                            } ${
                              isEditing
                                ? 'border-primary-hover ring-1 ring-primary/40 shadow-md'
                                : task.status === 'In Progress'
                                ? 'border-primary/60 ring-1 ring-primary/30 shadow-sm cursor-pointer'
                                : 'border-outline hover:border-outline-strong shadow-2xs cursor-pointer'
                            }`}
                          >
                            {isEditing ? (
                              <div className="flex flex-col gap-2.5">
                                <div className="flex flex-col gap-1">
                                  <span className="text-[10px] font-semibold uppercase text-muted">
                                    Title {isLogged && '(Locked)'}
                                  </span>
                                  <textarea
                                    rows={2}
                                    value={taskEditForm.title}
                                    disabled={isLogged || isBusy}
                                    onChange={(e) =>
                                      setTaskEditForm((prev) => ({
                                        ...prev,
                                        title: e.target.value,
                                      }))
                                    }
                                    className="w-full px-2.5 py-1.5 rounded-lg border border-outline-strong bg-surface text-xs text-on-surface disabled:opacity-60 focus:border-primary-hover focus:outline-none"
                                  />
                                </div>

                                {!isLogged && (
                                  <div className="flex flex-col gap-1">
                                    <span className="text-[10px] font-semibold uppercase text-muted">
                                      Project
                                    </span>
                                    <CustomSelect
                                      size="sm"
                                      ariaLabel="Edit Task Project"
                                      value={taskEditForm.projectId}
                                      onChange={(val) =>
                                        setTaskEditForm((prev) => ({ ...prev, projectId: val }))
                                      }
                                      options={projectSelectOptions}
                                      className="w-full"
                                    />
                                  </div>
                                )}

                                <div className="grid grid-cols-2 gap-2">
                                  <div className="flex flex-col gap-1">
                                    <span className="text-[10px] font-semibold uppercase text-muted">
                                      Priority
                                    </span>
                                    <CustomSelect
                                      size="sm"
                                      ariaLabel="Edit Task Priority"
                                      value={taskEditForm.priority}
                                      onChange={(val) =>
                                        setTaskEditForm((prev) => ({ ...prev, priority: val }))
                                      }
                                      options={PRIORITY_OPTIONS}
                                      className="w-full"
                                    />
                                  </div>
                                  <div className="flex flex-col gap-1">
                                    <span className="text-[10px] font-semibold uppercase text-muted">
                                      Column
                                    </span>
                                    <CustomSelect
                                      size="sm"
                                      ariaLabel="Edit Task Status"
                                      value={taskEditForm.status}
                                      onChange={(val) =>
                                        setTaskEditForm((prev) => ({ ...prev, status: val }))
                                      }
                                      options={TASK_COLUMN_OPTIONS}
                                      className="w-full"
                                    />
                                  </div>
                                </div>

                                <textarea
                                  rows={2}
                                  value={taskEditForm.notes}
                                  disabled={isBusy}
                                  onChange={(e) =>
                                    setTaskEditForm((prev) => ({ ...prev, notes: e.target.value }))
                                  }
                                  placeholder="Optional notes or test links..."
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-outline-strong bg-surface text-xs text-on-surface focus:border-primary-hover focus:outline-none"
                                />

                                <div className="flex items-center justify-end gap-1.5 pt-1">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={cancelEditingTask}
                                    className="px-2.5 py-1 rounded-lg border border-outline-strong hover:bg-surface-variant text-xs font-medium text-on-surface-variant cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleSaveTaskEdit(task)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 cursor-pointer"
                                  >
                                    <Save className="w-3 h-3" />
                                    Save
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      onClick={(e) => e.stopPropagation()}
                                      className="inline-flex items-center cursor-grab active:cursor-grabbing text-muted hover:text-on-surface shrink-0"
                                      title="Drag to move column"
                                    >
                                      <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${priorityStyle}`}
                                    >
                                      {task.priority}
                                    </span>
                                  </div>
                                  {projName && (
                                    <span className="px-2 py-0.5 rounded bg-surface-variant font-mono text-[11px] text-on-surface-variant truncate">
                                      {projName}
                                    </span>
                                  )}
                                </div>

                                <p
                                  className={`text-sm font-semibold leading-snug break-words line-clamp-3 ${
                                    task.status === 'Done'
                                      ? 'line-through text-muted'
                                      : 'text-on-surface'
                                  }`}
                                >
                                  {task.title}
                                </p>

                                {task.notes && (
                                  <p className="text-xs text-on-surface-variant line-clamp-2 whitespace-pre-wrap">
                                    {task.notes}
                                  </p>
                                )}

                                {isLogged && (
                                  <span className="inline-flex items-center gap-1 self-start px-2 py-0.5 rounded-full bg-success/15 border border-success/30 text-success text-[11px] font-semibold tabular-nums">
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    Logged to Daily Log ({task.logged_to_daily_log_date})
                                  </span>
                                )}

                                {isReopenedAfterLog && (
                                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                                    Reopened — original Daily Log entry stays locked.
                                  </p>
                                )}

                                <div className="pt-2 border-t border-outline flex items-center justify-between gap-2">
                                  <span className="text-[11px] text-muted truncate">
                                    {task.source_space_name
                                      ? `Google Chat · ${task.source_space_name}`
                                      : 'Manual Task'}
                                  </span>
                                  <div
                                    className="flex items-center gap-0.5 shrink-0"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {safeUrl && (
                                      <a
                                        href={safeUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open in Chat"
                                        onClick={(e) => e.stopPropagation()}
                                        className="p-1 rounded hover:bg-surface-variant text-on-surface-variant"
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        startEditingTask(task);
                                      }}
                                      title={
                                        isLogged
                                          ? 'Edit notes, priority, or status'
                                          : 'Edit task'
                                      }
                                      className="p-1 rounded hover:bg-surface-variant text-on-surface-variant cursor-pointer"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    {isLogged ? (
                                      <span
                                        title={`Locked because this task was already logged to Daily Log (${task.logged_to_daily_log_date}).`}
                                        className="p-1 rounded text-muted"
                                      >
                                        <Lock className="w-3.5 h-3.5" />
                                      </span>
                                    ) : confirmDeleteTaskId === task.id ? (
                                      <div className="inline-flex items-center gap-1 ml-0.5">
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            handleDeleteTask(task);
                                          }}
                                          className="px-1.5 py-0.5 rounded bg-error text-white text-[10px] font-semibold cursor-pointer"
                                        >
                                          Confirm
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setConfirmDeleteTaskId(null);
                                          }}
                                          className="px-1.5 py-0.5 rounded border border-outline text-[10px] text-on-surface-variant cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setConfirmDeleteTaskId(task.id);
                                        }}
                                        title="Remove task"
                                        className="p-1 rounded hover:bg-error-tint hover:text-error text-on-surface-variant cursor-pointer"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              </>
                            )}
                          </article>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="py-8 text-center text-sm text-muted">
            No tasks match your current filters. Approve a Chat Draft above or click{' '}
            <strong>New Task</strong>.
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {paginatedListTasks.map((task) => {
              const isBusy = busyTaskId === task.id;
              const isEditing = editingTaskId === task.id && taskEditForm !== null;
              const isLogged = Boolean(task.logged_to_daily_log_date);
              const isReopenedAfterLog = isLogged && task.status !== 'Done';
              const projName = task.project_id ? projectMap.get(task.project_id) : '';
              const safeUrl = sanitizeExternalUrl(task.source_url);
              const priorityStyle =
                PRIORITY_BADGE_STYLES[task.priority] || PRIORITY_BADGE_STYLES.Medium;

              return (
                <article
                  key={task.id}
                  className={`rounded-xl border p-4 flex flex-col gap-3 transition-colors ${
                    task.status === 'Done'
                      ? 'bg-surface/60 border-outline'
                      : 'bg-surface border-outline'
                  } ${isEditing ? 'border-primary-hover ring-1 ring-primary/30' : ''}`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                      {isEditing ? (
                        <div className="flex flex-col gap-2.5">
                          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
                            <div className="md:col-span-6 flex flex-col gap-1">
                              <span className="text-[11px] font-semibold uppercase text-muted">
                                Title {isLogged && '(Locked — already logged to Daily Log)'}
                              </span>
                              <input
                                type="text"
                                value={taskEditForm.title}
                                disabled={isLogged || isBusy}
                                onChange={(e) =>
                                  setTaskEditForm((prev) => ({ ...prev, title: e.target.value }))
                                }
                                className="w-full px-3 py-1.5 rounded-lg border border-outline-strong bg-surface-container text-sm text-on-surface disabled:opacity-60 focus:border-primary-hover focus:outline-none"
                              />
                            </div>
                            <div className="md:col-span-3 flex flex-col gap-1">
                              <span className="text-[11px] font-semibold uppercase text-muted">
                                Project {isLogged && '(Locked)'}
                              </span>
                              {isLogged ? (
                                <div className="px-3 py-2 rounded-lg border border-outline bg-surface-variant text-xs text-on-surface-variant">
                                  {projName || 'General / Multi-Project'}
                                </div>
                              ) : (
                                <CustomSelect
                                  ariaLabel="Edit Task Project"
                                  value={taskEditForm.projectId}
                                  onChange={(val) =>
                                    setTaskEditForm((prev) => ({ ...prev, projectId: val }))
                                  }
                                  options={projectSelectOptions}
                                  className="w-full"
                                />
                              )}
                            </div>
                            <div className="md:col-span-3 flex flex-col gap-1">
                              <span className="text-[11px] font-semibold uppercase text-muted">
                                Priority
                              </span>
                              <CustomSelect
                                ariaLabel="Edit Task Priority"
                                value={taskEditForm.priority}
                                onChange={(val) =>
                                  setTaskEditForm((prev) => ({ ...prev, priority: val }))
                                }
                                options={PRIORITY_OPTIONS}
                                className="w-full"
                              />
                            </div>
                          </div>
                          <textarea
                            rows={2}
                            value={taskEditForm.notes}
                            disabled={isBusy}
                            onChange={(e) =>
                              setTaskEditForm((prev) => ({ ...prev, notes: e.target.value }))
                            }
                            placeholder="Add optional notes or test links..."
                            className="w-full px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-xs text-on-surface focus:border-primary-hover focus:outline-none"
                          />
                        </div>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3
                              className={`text-sm font-semibold ${
                                task.status === 'Done'
                                  ? 'line-through text-muted'
                                  : 'text-on-surface'
                              }`}
                            >
                              {task.title}
                            </h3>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${priorityStyle}`}
                            >
                              {task.priority}
                            </span>
                            {projName && (
                              <span className="px-2 py-0.5 rounded bg-surface-variant font-mono text-[11px] text-on-surface">
                                {projName}
                              </span>
                            )}
                            {isLogged && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-success/15 border border-success/30 text-success text-[11px] font-semibold tabular-nums">
                                <CheckCircle2 className="w-3 h-3" />
                                Logged to Daily Log ({task.logged_to_daily_log_date})
                              </span>
                            )}
                          </div>

                          {task.notes && (
                            <p className="text-xs text-on-surface-variant whitespace-pre-wrap">
                              {task.notes}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                            {task.source_space_name ? (
                              <span className="inline-flex items-center gap-1">
                                <MessageSquare className="w-3 h-3" />
                                Google Chat · {task.source_space_name}
                                {task.sender_name ? ` (${task.sender_name})` : ''}
                              </span>
                            ) : (
                              <span>Manual Task</span>
                            )}
                            <span>·</span>
                            <span>Created {formatShortDate(task.created_at)}</span>
                            {safeUrl && (
                              <>
                                <span>·</span>
                                <a
                                  href={safeUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-on-surface-variant hover:text-on-surface underline underline-offset-2"
                                >
                                  Open in Chat
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              </>
                            )}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Status Transitions & Edit/Delete Controls */}
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSaveTaskEdit(task)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-xs font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            <Save className="w-3.5 h-3.5" />
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={cancelEditingTask}
                            className="px-3 py-1.5 rounded-lg border border-outline-strong hover:bg-surface-variant text-xs font-medium text-on-surface-variant cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <div
                            role="group"
                            aria-label="Task status"
                            className="inline-flex items-center rounded-lg border border-outline bg-surface-container p-0.5"
                          >
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTaskStatusChange(task, 'To Do')}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                                task.status === 'To Do'
                                  ? 'bg-primary text-on-primary font-semibold'
                                  : 'text-on-surface-variant hover:bg-surface-variant'
                              }`}
                            >
                              <Circle className="w-3 h-3" />
                              To Do
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTaskStatusChange(task, 'In Progress')}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                                task.status === 'In Progress'
                                  ? 'bg-primary text-on-primary font-semibold'
                                  : 'text-on-surface-variant hover:bg-surface-variant'
                              }`}
                            >
                              <Clock className="w-3 h-3" />
                              In Progress
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleTaskStatusChange(task, 'On Hold / Waiting for Data')
                              }
                              title="On Hold / Waiting for Data"
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                                task.status === 'On Hold / Waiting for Data'
                                  ? 'bg-amber-100 text-amber-900 font-semibold'
                                  : 'text-on-surface-variant hover:bg-surface-variant'
                              }`}
                            >
                              <PauseCircle className="w-3 h-3" />
                              On Hold
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTaskStatusChange(task, 'Done')}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                                task.status === 'Done'
                                  ? 'bg-success text-white font-semibold'
                                  : 'text-on-surface-variant hover:bg-surface-variant'
                              }`}
                            >
                              <Check className="w-3 h-3" />
                              Done
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => startEditingTask(task)}
                            title={
                              isLogged
                                ? 'Edit notes or priority (logged title & Daily Log entry stay locked)'
                                : 'Edit task'
                            }
                            className="p-1.5 rounded-lg border border-outline hover:bg-surface-variant text-on-surface-variant cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>

                          {isLogged ? (
                            <span
                              title={`Locked because this task was already logged to Daily Log (${task.logged_to_daily_log_date}).`}
                              className="p-1.5 rounded-lg border border-outline bg-surface-variant/60 text-muted"
                            >
                              <Lock className="w-3.5 h-3.5" />
                            </span>
                          ) : confirmDeleteTaskId === task.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteTask(task)}
                                className="px-2 py-1 rounded-lg bg-error text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteTaskId(null)}
                                className="px-2 py-1 rounded-lg border border-outline text-[11px] text-on-surface-variant cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteTaskId(task.id)}
                              title="Remove task"
                              className="p-1.5 rounded-lg border border-outline hover:bg-error-tint hover:text-error hover:border-error/30 text-on-surface-variant cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {isReopenedAfterLog && (
                    <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Already logged to Daily Log ({task.logged_to_daily_log_date}). Reopening
                        does not edit or remove that Daily Log entry, and marking it Done again will
                        not create a duplicate.
                      </span>
                    </div>
                  )}
                </article>
              );
            })}
            <div className="rounded-xl border border-outline overflow-hidden mt-1">
              <Pagination
                currentPage={safeListPage}
                totalItems={filteredTasks.length}
                pageSize={listPageSize}
                pageSizeOptions={[10, 20, 50]}
                itemLabel="tasks"
                onPageChange={setListPage}
                onPageSizeChange={(nextSize) => {
                  setListPageSize(nextSize);
                  setListPage(1);
                }}
              />
            </div>
          </div>
        )}
      </section>

      {/* Task Detail / Edit Modal (opened from Kanban card click) */}
      {detailTask && detailForm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Task details"
          onClick={closeTaskDetailModal}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-surface-container border border-outline rounded-2xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-outline bg-surface-container-low">
              <div className="flex flex-col gap-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      PRIORITY_BADGE_STYLES[detailTask.priority] || PRIORITY_BADGE_STYLES.Medium
                    }`}
                  >
                    {detailTask.priority}
                  </span>
                  {detailTask.logged_to_daily_log_date && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-success/15 border border-success/30 text-success text-[11px] font-semibold tabular-nums">
                      <CheckCircle2 className="w-3 h-3" />
                      Logged to Daily Log ({detailTask.logged_to_daily_log_date})
                    </span>
                  )}
                </div>
                <h2 className="font-headline text-lg font-bold text-on-surface">Task Details</h2>
              </div>
              <button
                type="button"
                onClick={closeTaskDetailModal}
                aria-label="Close task details"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleSaveDetailModal}
              className="flex-1 overflow-y-auto p-6 flex flex-col gap-4"
            >
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">
                  Task Title{' '}
                  {detailTask.logged_to_daily_log_date && (
                    <span className="text-muted font-normal">
                      (Locked — already logged to Daily Log)
                    </span>
                  )}
                </span>
                <textarea
                  rows={4}
                  required={!detailTask.logged_to_daily_log_date}
                  disabled={Boolean(detailTask.logged_to_daily_log_date) || savingDetail}
                  value={detailForm.title}
                  onChange={(e) =>
                    setDetailForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm text-on-surface whitespace-pre-wrap break-words disabled:opacity-65 focus:border-primary-hover focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-on-surface">Project</span>
                  {detailTask.logged_to_daily_log_date ? (
                    <div className="px-3 py-2 rounded-lg border border-outline bg-surface-variant text-sm text-on-surface-variant">
                      {detailTask.project_id
                        ? projectMap.get(detailTask.project_id) || 'General / Multi-Project'
                        : 'General / Multi-Project'}
                    </div>
                  ) : (
                    <CustomSelect
                      ariaLabel="Task Project"
                      value={detailForm.projectId}
                      onChange={(val) =>
                        setDetailForm((prev) => ({ ...prev, projectId: val }))
                      }
                      options={projectSelectOptions}
                      className="w-full"
                    />
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-on-surface">Priority</span>
                  <CustomSelect
                    ariaLabel="Task Priority"
                    value={detailForm.priority}
                    onChange={(val) =>
                      setDetailForm((prev) => ({ ...prev, priority: val }))
                    }
                    options={PRIORITY_OPTIONS}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-on-surface">Status</span>
                  <CustomSelect
                    ariaLabel="Task Status"
                    value={detailForm.status}
                    onChange={(val) =>
                      setDetailForm((prev) => ({ ...prev, status: val }))
                    }
                    options={TASK_COLUMN_OPTIONS}
                    className="w-full"
                  />
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">Notes</span>
                <textarea
                  rows={3}
                  disabled={savingDetail}
                  value={detailForm.notes}
                  onChange={(e) =>
                    setDetailForm((prev) => ({ ...prev, notes: e.target.value }))
                  }
                  placeholder="Add optional notes, build version, or test links..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm text-on-surface focus:border-primary-hover focus:outline-none"
                />
              </label>

              <div className="rounded-xl bg-surface border border-outline px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {detailTask.source_space_name ? (
                    <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                      Google Chat · <strong className="text-on-surface">{detailTask.source_space_name}</strong>
                      {detailTask.sender_name ? ` (${detailTask.sender_name})` : ''}
                    </span>
                  ) : (
                    <span>Manual Task</span>
                  )}
                  <span>·</span>
                  <span>Created {formatShortDate(detailTask.created_at)}</span>
                </div>
                {sanitizeExternalUrl(detailTask.source_url) && (
                  <a
                    href={sanitizeExternalUrl(detailTask.source_url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-on-surface hover:underline shrink-0"
                  >
                    Open in Chat
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>

              {detailError && (
                <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                  {detailError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-outline">
                <button
                  type="button"
                  disabled={savingDetail}
                  onClick={closeTaskDetailModal}
                  className="px-4 py-2 rounded-lg border border-outline-strong text-sm font-medium text-on-surface-variant hover:bg-surface-variant cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={savingDetail}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  {savingDetail ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Manual Task Modal */}
      {newTaskModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-lg bg-surface-container border border-outline rounded-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-outline pb-3 mb-4">
              <h2 className="font-headline text-lg font-bold text-on-surface">New QC Task</h2>
              <button
                type="button"
                onClick={() => setNewTaskModalOpen(false)}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateManualTask} className="flex flex-col gap-4">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">Task Title</span>
                <input
                  type="text"
                  required
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Retest GST tax rounding on Beta build..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-on-surface">Project</span>
                  <CustomSelect
                    ariaLabel="Project"
                    value={newTaskProjectId}
                    onChange={setNewTaskProjectId}
                    options={projectSelectOptions}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-on-surface">Priority</span>
                  <CustomSelect
                    ariaLabel="Priority"
                    value={newTaskPriority}
                    onChange={setNewTaskPriority}
                    options={PRIORITY_OPTIONS}
                    className="w-full"
                  />
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-on-surface">Notes (optional)</span>
                <textarea
                  rows={3}
                  value={newTaskNotes}
                  onChange={(e) => setNewTaskNotes(e.target.value)}
                  placeholder="Build version, test account, or reference link..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface-container text-sm focus:border-primary-hover focus:outline-none"
                />
              </label>

              {newTaskError && (
                <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                  {newTaskError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setNewTaskModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-outline-strong text-sm font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingNewTask}
                  className="px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {savingNewTask ? 'Saving…' : 'Create Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
