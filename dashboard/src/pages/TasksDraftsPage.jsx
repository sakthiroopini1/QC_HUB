import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  GripVertical,
  History,
  Kanban,
  LayoutList,
  Lock,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Undo2,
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
  { value: 'Brainstorming', label: 'Brainstorming' },
  { value: 'Recurring Task', label: 'Recurring Task' },
  { value: 'Done', label: 'Done' },
  { value: 'all', label: 'All Statuses' },
];

const TASK_COLUMN_OPTIONS = [
  { value: 'To Do', label: 'To Do' },
  { value: 'In Progress', label: 'In Progress' },
  { value: 'On Hold / Waiting for Data', label: 'On Hold / Waiting for Data' },
  { value: 'Brainstorming', label: 'Brainstorming' },
  { value: 'Recurring Task', label: 'Recurring Task' },
  { value: 'Done', label: 'Done' },
];

const DRAFT_PROMOTE_STATUS_OPTIONS = [
  { value: 'To Do', label: 'To Do' },
  { value: 'In Progress', label: 'In Progress' },
  { value: 'On Hold / Waiting for Data', label: 'On Hold / Waiting for Data' },
  { value: 'Brainstorming', label: 'Brainstorming' },
  { value: 'Recurring Task', label: 'Recurring Task' },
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
    label: 'On Hold',
    fullLabel: 'On Hold / Waiting for Data',
    dotClass: 'bg-amber-600',
    countClass: 'bg-amber-50 border border-amber-200 text-amber-800',
  },
  {
    key: 'Brainstorming',
    label: 'Brainstorming',
    dotClass: 'bg-indigo-500',
    countClass: 'bg-indigo-50 border border-indigo-200 text-indigo-800',
  },
  {
    key: 'Recurring Task',
    label: 'Recurring Task',
    dotClass: 'bg-teal-600',
    countClass: 'bg-teal-50 border border-teal-200 text-teal-800',
  },
  {
    key: 'Done',
    label: 'Done',
    dotClass: 'bg-success',
    countClass: 'bg-surface-container border border-outline text-success',
  },
];

const STATUS_BADGE_STYLES = {
  'To Do': 'bg-surface-variant text-on-surface-variant border border-outline',
  'In Progress': 'bg-primary-tint text-on-surface border border-primary/50',
  'On Hold / Waiting for Data': 'bg-amber-50 text-amber-800 border border-amber-200',
  Brainstorming: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
  'Recurring Task': 'bg-teal-50 text-teal-800 border border-teal-200',
  Done: 'bg-success/15 text-success border border-success/30',
};

const STATUS_SHORT_LABELS = {
  'On Hold / Waiting for Data': 'On Hold',
};

const PRIORITY_BADGE_STYLES = {
  Critical: 'bg-error text-white',
  High: 'bg-amber-100 text-amber-900 border border-amber-300',
  Medium: 'bg-surface-variant text-on-surface-variant border border-outline',
  Low: 'bg-surface text-muted border border-outline',
};

const VIEW_MODE_STORAGE_KEY = 'qc-hub:tasks-view-mode';

function readInitialViewMode() {
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return saved === 'list' || saved === 'kanban' ? saved : 'kanban';
  } catch {
    return 'kanban';
  }
}

function notifyDraftCountChanged() {
  window.dispatchEvent(new Event('qc-hub:drafts-updated'));
}

function formatTimePill(isoOrDate) {
  if (!isoOrDate) return '';
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

function getTodayIstDateString() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function formatDurationHM(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function formatClockHMS(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function formatSessionTimestamp(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  });
}

function cleanNoteSnippet(text) {
  if (!text) return '';
  return String(text)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-–—:|·,]+/, '')
    .trim();
}

const STATUS_DOT_CLASSES = {
  'To Do': 'bg-on-surface-variant',
  'In Progress': 'bg-primary',
  'On Hold / Waiting for Data': 'bg-amber-600',
  Brainstorming: 'bg-indigo-500',
  'Recurring Task': 'bg-teal-600',
  Done: 'bg-success',
};

function StatusChipDropdown({ value, options, onChange, disabled = false, ariaLabel }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState({ top: 0, left: 0, openUp: false });
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;

    function updatePosition() {
      const btn = triggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuHeight = 250;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < menuHeight && rect.top > menuHeight;
      setCoords({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left: Math.min(Math.max(8, rect.left), window.innerWidth - 230),
        openUp,
      });
    }

    updatePosition();

    function handleClickOutside(e) {
      if (
        triggerRef.current &&
        !triggerRef.current.contains(e.target) &&
        menuRef.current &&
        !menuRef.current.contains(e.target)
      ) {
        setOpen(false);
      }
    }

    function handleKeyDown(e) {
      if (e.key === 'Escape') setOpen(false);
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open]);

  const badgeStyle = STATUS_BADGE_STYLES[value] || STATUS_BADGE_STYLES['To Do'];
  const chipLabel = STATUS_SHORT_LABELS[value] || value;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={value}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-opacity disabled:opacity-50 ${badgeStyle}`}
      >
        <span>{chipLabel}</span>
        <ChevronDown
          className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              transform: coords.openUp ? 'translateY(-100%)' : 'none',
            }}
            className="z-[60] w-[222px] rounded-xl bg-surface-container border border-outline shadow-xl py-1.5"
          >
            {options.map((opt) => {
              const selected = opt.value === value;
              const dotClass = STATUS_DOT_CLASSES[opt.value] || 'bg-muted';
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setOpen(false);
                    if (opt.value !== value) onChange(opt.value);
                  }}
                  className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    selected
                      ? 'bg-primary-tint text-on-surface font-semibold'
                      : 'text-on-surface-variant hover:bg-surface-variant font-medium'
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`} aria-hidden="true" />
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {selected && <Check className="w-3.5 h-3.5 text-on-surface shrink-0" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

export default function TasksDraftsPage() {
  const { profile, role } = useAuth();
  const canManage = role === 'admin' || role === 'qc_engineer';

  // Active workspace tab: 'active' | 'drafts' | 'done'
  const [activeTab, setActiveTab] = useState('active');
  const [lastReviewedAt, setLastReviewedAt] = useState(() => new Date());
  const [refreshing, setRefreshing] = useState(false);

  // Draft triage state
  const [busyDraftId, setBusyDraftId] = useState(null);
  const [showReviewedDrafts, setShowReviewedDrafts] = useState(false);

  // "Convert Draft to Task" modal state
  const [promoteDraft, setPromoteDraft] = useState(null);
  const [promoteForm, setPromoteForm] = useState(null);
  const [savingPromote, setSavingPromote] = useState(false);
  const [promoteError, setPromoteError] = useState('');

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

  // Task Detail / Edit modal
  const [detailTaskId, setDetailTaskId] = useState(null);
  const [detailForm, setDetailForm] = useState(null);
  const [savingDetail, setSavingDetail] = useState(false);
  const [detailError, setDetailError] = useState('');

  // Time Tracking state
  const [activeTimer, setActiveTimer] = useState(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [timerBusy, setTimerBusy] = useState(false);
  const [detailTimeLogs, setDetailTimeLogs] = useState([]);
  const [detailTimeLoading, setDetailTimeLoading] = useState(false);
  const [manualHours, setManualHours] = useState('0');
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualNote, setManualNote] = useState('');
  const [savingManualTime, setSavingManualTime] = useState(false);
  const [deletingTimeLogId, setDeletingTimeLogId] = useState(null);
  const [timeEntryError, setTimeEntryError] = useState('');

  // Busy / delete confirmation state
  const [busyTaskId, setBusyTaskId] = useState(null);
  const [confirmDeleteTaskId, setConfirmDeleteTaskId] = useState(null);

  // Manual "+ New Task" modal
  const [newTaskModalOpen, setNewTaskModalOpen] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskProjectId, setNewTaskProjectId] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState('Medium');
  const [newTaskStatus, setNewTaskStatus] = useState('To Do');
  const [newTaskNotes, setNewTaskNotes] = useState('');
  const [savingNewTask, setSavingNewTask] = useState(false);
  const [newTaskError, setNewTaskError] = useState('');

  // Page-level feedback banners
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Auto-dismiss success/info banners after 3.5 seconds; keep error banners until manually dismissed
  useEffect(() => {
    if (!actionNotice) return undefined;
    const timerId = window.setTimeout(() => {
      setActionNotice('');
    }, 3500);
    return () => window.clearTimeout(timerId);
  }, [actionNotice]);

  // Live 1-second tick only while a timer is actively running
  useEffect(() => {
    if (!activeTimer) return undefined;
    setNowTick(Date.now());
    const intervalId = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [activeTimer]);

  function handleSetViewMode(nextMode) {
    setViewMode(nextMode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage errors (private browsing / quota)
    }
  }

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
          'id, project_id, source_draft_id, title, notes, source_space_name, source_url, sender_name, priority, status, due_date, completed_at, logged_to_daily_log_id, logged_to_daily_log_date, total_time_seconds, created_at, updated_at'
        )
        .order('created_at', { ascending: false })
        .limit(150);
      if (error) throw error;
      return data || [];
    },
    [],
    canManage
  );

  // Refresh-safe lookup for any actively running timer belonging to the signed-in user
  const { refetch: refetchActiveTimer } = useDedupedQuery(
    profile?.id ? `tasks:active_timer:${profile.id}` : 'tasks:active_timer:none',
    async () => {
      if (!profile?.id) return null;
      const { data, error } = await supabase
        .from('qc_task_time_logs')
        .select(
          'id, task_id, owner_user_id, started_at, ended_at, duration_seconds, entry_type, note, created_at'
        )
        .eq('owner_user_id', profile.id)
        .is('ended_at', null)
        .order('started_at', { ascending: false })
        .limit(1);
      if (error) throw error;
      const running = Array.isArray(data) && data.length > 0 ? data[0] : null;
      setActiveTimer(running);
      return running;
    },
    [profile?.id],
    Boolean(canManage && profile?.id)
  );

  const activeElapsedSeconds = useMemo(() => {
    if (!activeTimer?.started_at) return 0;
    const startedMs = Date.parse(activeTimer.started_at);
    if (Number.isNaN(startedMs)) return 0;
    return Math.max(0, Math.floor((nowTick - startedMs) / 1000));
  }, [activeTimer, nowTick]);

  const activeTimerTask = useMemo(
    () => (activeTimer ? (tasks || []).find((t) => t.id === activeTimer.task_id) || null : null),
    [activeTimer, tasks]
  );

  function getTaskDisplaySeconds(task) {
    const base = Math.max(0, Number(task?.total_time_seconds) || 0);
    if (activeTimer && activeTimer.task_id === task?.id) {
      return base + activeElapsedSeconds;
    }
    return base;
  }

  async function loadTaskTimeLogs(taskId) {
    if (!taskId) {
      setDetailTimeLogs([]);
      return;
    }
    setDetailTimeLoading(true);
    setTimeEntryError('');
    try {
      const { data, error } = await supabase
        .from('qc_task_time_logs')
        .select(
          'id, task_id, owner_user_id, started_at, ended_at, duration_seconds, entry_type, note, created_at'
        )
        .eq('task_id', taskId)
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      setDetailTimeLogs(data || []);
    } catch (err) {
      setTimeEntryError(
        getFriendlyErrorMessage(err, "Couldn't load time history for this task.")
      );
    } finally {
      setDetailTimeLoading(false);
    }
  }

  async function recalculateTaskTotalSeconds(taskId) {
    const { data, error } = await supabase
      .from('qc_task_time_logs')
      .select('duration_seconds')
      .eq('task_id', taskId)
      .not('ended_at', 'is', null);
    if (error) throw error;

    const totalSeconds = (data || []).reduce(
      (sum, row) => sum + Math.max(0, Number(row.duration_seconds) || 0),
      0
    );

    const { error: updErr } = await supabase
      .from('qc_tasks')
      .update({ total_time_seconds: totalSeconds })
      .eq('id', taskId);
    if (updErr) throw updErr;

    setTasks((current) =>
      Array.isArray(current)
        ? current.map((item) =>
            item.id === taskId ? { ...item, total_time_seconds: totalSeconds } : item
          )
        : current
    );

    return totalSeconds;
  }

  async function stopRunningTimer(timerToStop, { silent = false } = {}) {
    if (!timerToStop?.id) return 0;
    const endedAtIso = new Date().toISOString();
    const startedMs = Date.parse(timerToStop.started_at);
    const elapsedSeconds = Number.isNaN(startedMs)
      ? 0
      : Math.max(1, Math.floor((Date.now() - startedMs) / 1000));

    const { error: stopErr } = await supabase
      .from('qc_task_time_logs')
      .update({
        ended_at: endedAtIso,
        duration_seconds: elapsedSeconds,
      })
      .eq('id', timerToStop.id);
    if (stopErr) throw stopErr;

    setActiveTimer((prev) => (prev?.id === timerToStop.id ? null : prev));
    await recalculateTaskTotalSeconds(timerToStop.task_id);

    if (detailTaskId === timerToStop.task_id) {
      await loadTaskTimeLogs(timerToStop.task_id);
    }

    if (!silent) {
      const targetTask = (tasks || []).find((t) => t.id === timerToStop.task_id);
      const label = targetTask?.title ? `"${targetTask.title}"` : 'task';
      setActionNotice(`Stopped timer on ${label} (+${formatDurationHM(elapsedSeconds)}).`);
    }

    return elapsedSeconds;
  }

  async function handleStopActiveTimer() {
    if (!activeTimer || timerBusy) return;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');
    try {
      await stopRunningTimer(activeTimer);
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't stop the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
    }
  }

  async function handleToggleTimer(task) {
    if (!canManage || !profile?.id || !task?.id || timerBusy) return;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');

    try {
      // Clicking Stop on the currently running task
      if (activeTimer && activeTimer.task_id === task.id) {
        await stopRunningTimer(activeTimer);
        return;
      }

      // Single active timer rule: stop any previously running timer first
      if (activeTimer) {
        await stopRunningTimer(activeTimer, { silent: true });
      }

      const startedAtIso = new Date().toISOString();
      const { data: createdLog, error: insErr } = await supabase
        .from('qc_task_time_logs')
        .insert({
          task_id: task.id,
          owner_user_id: profile.id,
          started_at: startedAtIso,
          ended_at: null,
          duration_seconds: 0,
          entry_type: 'timer',
          note: '',
        })
        .select(
          'id, task_id, owner_user_id, started_at, ended_at, duration_seconds, entry_type, note, created_at'
        )
        .single();
      if (insErr) throw insErr;

      setActiveTimer(createdLog);
      setNowTick(Date.now());
      if (detailTaskId === task.id) {
        await loadTaskTimeLogs(task.id);
      }
      setActionNotice(`Started timer for "${task.title}".`);
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't update the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
    }
  }

  async function handleAddManualTime() {
    if (!canManage || !profile?.id || !detailTask?.id || savingManualTime) return;
    const h = Math.max(0, Number.parseInt(manualHours, 10) || 0);
    const m = Math.max(0, Number.parseInt(manualMinutes, 10) || 0);
    const durationSeconds = h * 3600 + m * 60;
    if (durationSeconds <= 0) {
      setTimeEntryError('Please enter at least 1 minute to log time.');
      return;
    }

    setSavingManualTime(true);
    setTimeEntryError('');
    setActionError('');

    try {
      const nowIso = new Date().toISOString();
      const { error: insErr } = await supabase.from('qc_task_time_logs').insert({
        task_id: detailTask.id,
        owner_user_id: profile.id,
        started_at: nowIso,
        ended_at: nowIso,
        duration_seconds: durationSeconds,
        entry_type: 'manual',
        note: manualNote.trim(),
      });
      if (insErr) throw insErr;

      await recalculateTaskTotalSeconds(detailTask.id);
      await loadTaskTimeLogs(detailTask.id);
      setManualHours('0');
      setManualMinutes('30');
      setManualNote('');
      setActionNotice(`Added ${formatDurationHM(durationSeconds)} to "${detailTask.title}".`);
    } catch (err) {
      setTimeEntryError(
        getFriendlyErrorMessage(err, "Couldn't add manual time right now. Please try again.")
      );
    } finally {
      setSavingManualTime(false);
    }
  }

  async function handleDeleteTimeLog(entry) {
    if (!canManage || !entry?.id || !detailTask?.id || deletingTimeLogId) return;
    setDeletingTimeLogId(entry.id);
    setTimeEntryError('');

    try {
      const { error: delErr } = await supabase
        .from('qc_task_time_logs')
        .delete()
        .eq('id', entry.id);
      if (delErr) throw delErr;

      if (activeTimer?.id === entry.id) {
        setActiveTimer(null);
      }

      await recalculateTaskTotalSeconds(detailTask.id);
      await loadTaskTimeLogs(detailTask.id);
      setActionNotice('Removed time entry.');
    } catch (err) {
      setTimeEntryError(
        getFriendlyErrorMessage(err, "Couldn't remove this time entry. Please try again.")
      );
    } finally {
      setDeletingTimeLogId(null);
    }
  }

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
      { value: '', label: 'General / Ops' },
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

  const latestReviewedDisplay = useMemo(() => {
    let latestMs = lastReviewedAt.getTime();
    for (const d of drafts || []) {
      if (d.reviewed_at) {
        const ms = Date.parse(d.reviewed_at);
        if (!Number.isNaN(ms) && ms > latestMs) latestMs = ms;
      }
    }
    return formatTimePill(new Date(latestMs));
  }, [drafts, lastReviewedAt]);

  const activeTasksCount = useMemo(
    () => (tasks || []).filter((t) => t.status !== 'Done').length,
    [tasks]
  );

  const doneTodayTasks = useMemo(() => {
    const todayIst = getTodayIstDateString();
    return (tasks || []).filter(
      (t) =>
        t.status === 'Done' &&
        (t.logged_to_daily_log_date === todayIst ||
          (t.completed_at &&
            new Date(Date.parse(t.completed_at) + 5.5 * 3600 * 1000).toISOString().slice(0, 10) ===
              todayIst))
    );
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const term = debouncedSearch.trim().toLowerCase();
    return (tasks || []).filter((task) => {
      if (statusFilter === 'active' && task.status === 'Done') return false;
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
        task.status,
        projName,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [tasks, statusFilter, projectFilter, debouncedSearch, projectMap]);

  const kanbanColumnsData = useMemo(() => {
    const visibleCols =
      statusFilter === 'active'
        ? KANBAN_COLUMNS.filter((c) => c.key !== 'Done')
        : statusFilter !== 'all'
          ? KANBAN_COLUMNS.filter((c) => c.key === statusFilter)
          : KANBAN_COLUMNS;
    return visibleCols.map((col) => ({
      ...col,
      tasks: filteredTasks.filter((t) => t.status === col.key),
    }));
  }, [filteredTasks, statusFilter]);

  const totalTaskPages = Math.max(1, Math.ceil(filteredTasks.length / Math.max(1, listPageSize)));
  const safeListPage = Math.min(listPage, totalTaskPages);
  const paginatedListTasks = useMemo(() => {
    const start = (safeListPage - 1) * listPageSize;
    return filteredTasks.slice(start, start + listPageSize);
  }, [filteredTasks, safeListPage, listPageSize]);

  // --- Draft Triage ("Convert Draft to Task" modal) ---

  function openPromoteModal(draft) {
    if (!canManage || !draft?.id) return;
    setPromoteDraft(draft);
    setPromoteError('');
    setPromoteForm({
      title: '',
      notes: draft.raw_message || '',
      projectId: draft.project_id || '',
      priority: 'Medium',
      status: 'To Do',
    });
  }

  function closePromoteModal() {
    if (savingPromote) return;
    setPromoteDraft(null);
    setPromoteForm(null);
    setPromoteError('');
  }

  async function handleConfirmPromote(e) {
    e.preventDefault();
    if (!canManage || !promoteDraft?.id || !promoteForm) return;
    const trimmedTitle = promoteForm.title.trim();
    if (!trimmedTitle) {
      setPromoteError('Please enter a clear, concise task title before saving.');
      return;
    }

    setSavingPromote(true);
    setPromoteError('');
    setActionError('');
    setActionNotice('');

    try {
      const { error } = await supabase.rpc('promote_task_draft', {
        p_draft_id: promoteDraft.id,
        p_title: trimmedTitle,
        p_project_id: promoteForm.projectId || null,
        p_priority: promoteForm.priority || 'Medium',
        p_notes: promoteForm.notes,
        p_status: promoteForm.status || 'To Do',
      });
      if (error) throw error;

      setPromoteDraft(null);
      setPromoteForm(null);
      setLastReviewedAt(new Date());
      setActionNotice(`Added "${trimmedTitle}" to Active Tasks (${promoteForm.status || 'To Do'}).`);
      await Promise.all([refetchDrafts(), refetchTasks()]);
      notifyDraftCountChanged();
    } catch (err) {
      setPromoteError(
        getFriendlyErrorMessage(err, "Couldn't convert this draft to a task. Please try again.")
      );
    } finally {
      setSavingPromote(false);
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

      setLastReviewedAt(new Date());
      setActionNotice('Discarded draft. It won’t reappear on future Google Chat syncs.');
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

  // --- Manual Task Creation ---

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
        status: newTaskStatus || 'To Do',
      });
      if (error) throw error;

      const createdTitle = newTaskTitle.trim();
      setNewTaskTitle('');
      setNewTaskProjectId('');
      setNewTaskPriority('Medium');
      setNewTaskStatus('To Do');
      setNewTaskNotes('');
      setNewTaskModalOpen(false);
      setActionNotice(`Added "${createdTitle}" to Active Tasks.`);
      await refetchTasks();
    } catch (err) {
      setNewTaskError(
        getFriendlyErrorMessage(err, "Couldn't create this task. Please try again.")
      );
    } finally {
      setSavingNewTask(false);
    }
  }

  // --- Status Change (Optimistic UI + Supabase / complete_qc_task RPC) ---

  async function handleTaskStatusChange(task, nextStatus) {
    if (!canManage || !task?.id || task.status === nextStatus) return;

    const prevTasks = Array.isArray(tasks) ? tasks : [];
    const nowIso = new Date().toISOString();

    setTasks((current) =>
      Array.isArray(current)
        ? current.map((item) =>
            item.id === task.id
              ? {
                  ...item,
                  status: nextStatus,
                  completed_at: nextStatus === 'Done' ? item.completed_at || nowIso : null,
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
        // Auto-stop running timer on this task before completing
        if (activeTimer && activeTimer.task_id === task.id) {
          await stopRunningTimer(activeTimer, { silent: true });
        }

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
      setTasks(prevTasks);
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't update this task's status. Please try again.")
      );
    } finally {
      setBusyTaskId(null);
    }
  }

  // --- Drag & Drop ---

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

  // --- Task Detail / Edit Modal ---

  function openTaskDetailModal(task) {
    if (!task?.id) return;
    setDetailTaskId(task.id);
    setDetailError('');
    setTimeEntryError('');
    setConfirmDeleteTaskId(null);
    setManualHours('0');
    setManualMinutes('30');
    setManualNote('');
    setDetailForm({
      title: task.title || '',
      projectId: task.project_id || '',
      priority: task.priority || 'Medium',
      status: task.status || 'To Do',
      notes: task.notes || '',
    });
    loadTaskTimeLogs(task.id);
  }

  function closeTaskDetailModal() {
    if (savingDetail) return;
    setDetailTaskId(null);
    setDetailForm(null);
    setDetailError('');
    setDetailTimeLogs([]);
    setTimeEntryError('');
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
        if (activeTimer && activeTimer.task_id === detailTask.id) {
          await stopRunningTimer(activeTimer, { silent: true });
        }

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
      setDetailTaskId(null);
      setDetailForm(null);
      await refetchTasks();
    } catch (err) {
      setDetailError(
        getFriendlyErrorMessage(err, "Couldn't save your task changes. Please try again.")
      );
    } finally {
      setSavingDetail(false);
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

      if (activeTimer?.task_id === task.id) {
        setActiveTimer(null);
      }
      setConfirmDeleteTaskId(null);
      if (detailTaskId === task.id) {
        setDetailTaskId(null);
        setDetailForm(null);
      }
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
    setRefreshing(true);
    setActionError('');
    try {
      await Promise.all([refetchDrafts(), refetchTasks(), refetchActiveTimer()]);
      setLastReviewedAt(new Date());
      notifyDraftCountChanged();
    } finally {
      setRefreshing(false);
    }
  }

  const tabs = [
    { key: 'active', label: 'Active Tasks', count: activeTasksCount },
    { key: 'drafts', label: 'Chat Drafts', count: pendingDrafts.length },
    { key: 'done', label: 'Completed Today', count: doneTodayTasks.length },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Clean Single-Line Header */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-headline text-2xl font-bold text-on-surface tracking-tight">
            Tasks &amp; Drafts
          </h1>
          <p className="text-sm text-muted mt-1">
            Triage Google Chat @mentions, track active QC tasks, and auto-log completed work to
            Daily Logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Floating Live Timer Pill (Visible only when a timer is actively running) */}
          {activeTimer && (
            <div className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-full bg-primary-tint border border-primary text-on-surface shadow-[0_1px_2px_rgba(17,24,39,0.06)]">
              <span
                className="w-2 h-2 rounded-full bg-success animate-pulse shrink-0"
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={() => activeTimerTask && openTaskDetailModal(activeTimerTask)}
                title={activeTimerTask?.title || 'Active timer task'}
                className="text-[13px] font-medium text-on-surface max-w-[155px] truncate hover:underline cursor-pointer"
              >
                {activeTimerTask?.title || 'Tracking task…'}
              </button>
              <span className="font-mono text-xs font-medium text-on-surface tabular-nums px-1.5 py-0.5 rounded bg-surface-container border border-outline">
                {formatClockHMS(activeElapsedSeconds)}
              </span>
              <button
                type="button"
                disabled={timerBusy}
                onClick={handleStopActiveTimer}
                title="Stop active timer"
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-error text-white hover:opacity-90 text-[11px] font-semibold disabled:opacity-50 cursor-pointer transition-opacity"
              >
                <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              setNewTaskError('');
              setNewTaskModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.06)] cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Task</span>
          </button>
        </div>
      </header>

      {/* Feedback Banners */}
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

      {/* Single Clean 3-Tab Workspace Card */}
      <section
        aria-label="Tasks and Drafts Workspace"
        className="bg-surface-container text-on-surface border border-outline rounded-xl shadow-[0_1px_3px_rgba(17,24,39,0.04),0_4px_12px_rgba(17,24,39,0.03)] flex flex-col"
      >
        {/* Top Tab Bar */}
        <div className="px-6 pt-3 border-b border-outline flex flex-wrap items-center justify-between gap-3">
          <div role="tablist" aria-label="Workspace Sections" className="flex items-center gap-6">
            {tabs.map((tab) => {
              const isSelected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  role="tab"
                  aria-selected={isSelected}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`pb-3 border-b-2 inline-flex items-center gap-2 text-sm transition-colors cursor-pointer whitespace-nowrap ${
                    isSelected
                      ? 'border-primary text-on-surface font-semibold'
                      : 'border-transparent text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
                      isSelected
                        ? 'bg-primary-tint border border-primary/50 text-on-surface'
                        : 'bg-surface-variant text-on-surface-variant'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="pb-2.5 flex flex-wrap items-center gap-3 text-on-surface-variant text-xs">
            <button
              type="button"
              onClick={handleRefreshAll}
              disabled={refreshing}
              title="Refresh drafts and tasks"
              className="inline-flex items-center gap-1.5 text-muted hover:text-on-surface tabular-nums cursor-pointer transition-colors disabled:opacity-60"
            >
              {refreshing ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <History className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                Last Reviewed{latestReviewedDisplay ? ` at ${latestReviewedDisplay}` : ''}
              </span>
            </button>
            <span className="text-outline-strong" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-success shrink-0" aria-hidden="true" />
              <span>Done tasks auto-log to Daily Logs</span>
            </span>
          </div>
        </div>

        {/* ============================================================
            TAB PANEL 1: ACTIVE TASKS
           ============================================================ */}
        {activeTab === 'active' && (
          <div className="p-6 flex flex-col gap-4">
            {/* Single-Row Filter + View Toggle Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
                <div className="relative flex-1 min-w-[200px] max-w-xs">
                  <label className="sr-only" htmlFor="tasks-filter-search">
                    Search tasks
                  </label>
                  <Search
                    className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="tasks-filter-search"
                    type="search"
                    value={searchInput}
                    onChange={(e) => {
                      setSearchInput(e.target.value);
                      setListPage(1);
                    }}
                    placeholder="Search tasks, rooms, or modules..."
                    className="w-full pl-9 pr-3 py-2 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none text-sm"
                  />
                </div>

                <CustomSelect
                  ariaLabel="Filter by project"
                  value={projectFilter}
                  onChange={(val) => {
                    setProjectFilter(val);
                    setListPage(1);
                  }}
                  options={projectFilterOptions}
                  className="min-w-[165px]"
                />

                <CustomSelect
                  ariaLabel="Filter by status"
                  value={statusFilter}
                  onChange={(val) => {
                    setStatusFilter(val);
                    setListPage(1);
                  }}
                  options={TASK_STATUS_FILTER_OPTIONS}
                  className="min-w-[195px]"
                />
              </div>

              <div
                role="group"
                aria-label="Layout mode"
                className="inline-flex items-center p-1 rounded-lg bg-surface-variant border border-outline shrink-0"
              >
                <button
                  type="button"
                  aria-pressed={viewMode === 'kanban'}
                  onClick={() => handleSetViewMode('kanban')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                    viewMode === 'kanban'
                      ? 'bg-primary text-on-primary font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.08)]'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  <Kanban className="w-4 h-4" aria-hidden="true" />
                  <span>Board</span>
                </button>
                <button
                  type="button"
                  aria-pressed={viewMode === 'list'}
                  onClick={() => handleSetViewMode('list')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-primary text-on-primary font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.08)]'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  <LayoutList className="w-4 h-4" aria-hidden="true" />
                  <span>List</span>
                </button>
              </div>
            </div>

            {/* Content Area: Board or List */}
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
                      className={`w-[276px] min-w-[276px] shrink-0 rounded-xl border p-3.5 flex flex-col gap-3 min-h-[380px] transition-all ${
                        isDropTarget
                          ? 'bg-primary-tint/50 border-dashed border-primary-hover ring-2 ring-primary/40'
                          : 'bg-surface border-outline'
                      }`}
                    >
                      <div className="flex items-center justify-between px-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2.5 h-2.5 rounded-full inline-block shrink-0 ${col.dotClass}`}
                            aria-hidden="true"
                          />
                          <h2
                            title={col.fullLabel || col.label}
                            className="font-headline text-sm font-bold text-on-surface truncate"
                          >
                            {col.label}
                          </h2>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums shrink-0 ${col.countClass}`}
                        >
                          {col.tasks.length}
                        </span>
                      </div>

                      <div className="flex flex-col gap-2.5 flex-1">
                        {col.tasks.length === 0 ? (
                          <div
                            className={`flex-1 min-h-[200px] rounded-lg border-2 border-dashed flex flex-col items-center justify-center text-center p-4 gap-2 transition-colors ${
                              isDropTarget
                                ? 'border-primary-hover bg-primary-tint/40'
                                : 'border-outline-strong/60 bg-surface-container/60'
                            }`}
                          >
                            <CheckCircle2
                              className={`w-5 h-5 ${
                                col.key === 'Done' ? 'text-success' : 'text-muted'
                              }`}
                            />
                            <p className="text-xs text-muted max-w-[190px]">
                              {col.key === 'Done'
                                ? 'Drop a task here to mark Done & auto-log to Daily Logs'
                                : `Drag a task here to move it to ${col.label}.`}
                            </p>
                          </div>
                        ) : (
                          col.tasks.map((task) => {
                            const isBusy = busyTaskId === task.id;
                            const isDragging = draggedTaskId === task.id;
                            const isRunning = activeTimer?.task_id === task.id;
                            const isLogged = Boolean(task.logged_to_daily_log_date);
                            const isReopenedAfterLog = isLogged && task.status !== 'Done';
                            const projName = task.project_id ? projectMap.get(task.project_id) : '';
                            const safeUrl = sanitizeExternalUrl(task.source_url);
                            const notePreview = cleanNoteSnippet(task.notes);
                            const priorityStyle =
                              PRIORITY_BADGE_STYLES[task.priority] || PRIORITY_BADGE_STYLES.Medium;

                            return (
                              <article
                                key={task.id}
                                draggable={canManage && !isBusy}
                                onDragStart={(e) => handleCardDragStart(e, task)}
                                onDragEnd={handleCardDragEnd}
                                onClick={() => {
                                  if (wasDraggingRef.current) return;
                                  openTaskDetailModal(task);
                                }}
                                className={`bg-surface-container rounded-xl p-3.5 flex flex-col gap-2.5 shadow-[0_1px_2px_rgba(17,24,39,0.03)] transition-all cursor-pointer ${
                                  isDragging ? 'opacity-50 scale-[0.98]' : ''
                                } ${
                                  isRunning
                                    ? 'border-2 border-primary ring-2 ring-primary/25'
                                    : 'border border-outline hover:border-outline-strong'
                                }`}
                              >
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
                                      className={`px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${priorityStyle}`}
                                    >
                                      {task.priority}
                                    </span>
                                  </div>
                                  {projName && (
                                    <span className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant font-mono text-[11px] truncate max-w-[130px]">
                                      {projName}
                                    </span>
                                  )}
                                </div>

                                <div className="min-w-0">
                                  <h3
                                    className={`text-sm font-semibold leading-snug break-words line-clamp-3 ${
                                      task.status === 'Done'
                                        ? 'line-through text-muted'
                                        : 'text-on-surface'
                                    }`}
                                  >
                                    {task.title}
                                  </h3>
                                  {notePreview && (
                                    <p className="text-xs text-muted mt-1 line-clamp-2 whitespace-pre-wrap">
                                      {notePreview}
                                    </p>
                                  )}
                                </div>

                                {isLogged && (
                                  <span className="inline-flex items-center gap-1 self-start px-2 py-0.5 rounded-full bg-success text-white text-[10px] font-semibold tabular-nums">
                                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                                    Logged to Daily Log
                                  </span>
                                )}

                                {isReopenedAfterLog && (
                                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                                    Reopened — original log entry stays locked.
                                  </p>
                                )}

                                <div
                                  className="pt-2.5 border-t border-outline flex items-center justify-between gap-2"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <div className="inline-flex items-center gap-1.5 min-w-0">
                                    <button
                                      type="button"
                                      disabled={timerBusy || isBusy}
                                      onClick={() => handleToggleTimer(task)}
                                      title={isRunning ? 'Stop timer' : 'Start timer'}
                                      aria-label={isRunning ? 'Stop timer' : 'Start timer'}
                                      className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                                        isRunning
                                          ? 'bg-error text-white hover:opacity-90'
                                          : 'bg-surface-variant hover:bg-primary text-on-surface'
                                      }`}
                                    >
                                      {isRunning ? (
                                        <Square className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                                      ) : (
                                        <Play className="w-3 h-3 fill-current ml-0.5" aria-hidden="true" />
                                      )}
                                    </button>
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-surface border border-outline font-mono text-[11px] font-medium tabular-nums text-on-surface whitespace-nowrap">
                                      {isRunning && (
                                        <span
                                          className="w-1.5 h-1.5 rounded-full bg-success animate-pulse shrink-0"
                                          aria-hidden="true"
                                        />
                                      )}
                                      {formatDurationHM(getTaskDisplaySeconds(task))}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {safeUrl && (
                                      <a
                                        href={safeUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open in Chat"
                                        className="p-1 rounded hover:bg-surface-variant text-on-surface-variant"
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    )}
                                    {task.status !== 'Done' && (
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => handleTaskStatusChange(task, 'Done')}
                                        title="Mark Done & log to Daily Logs"
                                        aria-label="Mark Done"
                                        className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 bg-success text-white hover:opacity-90 disabled:opacity-50 cursor-pointer transition-opacity"
                                      >
                                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                                      </button>
                                    )}
                                  </div>
                                </div>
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
              <div className="rounded-xl border border-dashed border-outline-strong bg-surface py-12 px-6 text-center flex flex-col items-center gap-2">
                <p className="text-sm font-semibold text-on-surface">
                  No tasks match your current filters
                </p>
                <p className="text-xs text-muted max-w-md">
                  Try clearing your search or status filter, review pending items in Chat Drafts, or
                  click <strong>+ New Task</strong>.
                </p>
              </div>
            ) : (
              <div className="border border-outline rounded-xl overflow-hidden bg-surface-container">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-surface-container-low border-b border-outline">
                        <th className="py-3 px-4 text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                          Task
                        </th>
                        <th className="py-3 px-4 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                          Project
                        </th>
                        <th className="py-3 px-4 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                          Status
                        </th>
                        <th className="py-3 px-4 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                          Time Tracked
                        </th>
                        <th className="py-3 px-4 text-[11px] font-semibold uppercase tracking-wider text-on-surface text-right whitespace-nowrap">
                          Action
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline bg-surface-container">
                      {paginatedListTasks.map((task) => {
                        const isBusy = busyTaskId === task.id;
                        const isRunning = activeTimer?.task_id === task.id;
                        const isLogged = Boolean(task.logged_to_daily_log_date);
                        const projName = task.project_id ? projectMap.get(task.project_id) : '';
                        const safeUrl = sanitizeExternalUrl(task.source_url);
                        const notePreview = cleanNoteSnippet(task.notes);
                        const priorityStyle =
                          PRIORITY_BADGE_STYLES[task.priority] || PRIORITY_BADGE_STYLES.Medium;

                        return (
                          <tr
                            key={task.id}
                            className={`transition-colors ${
                              isRunning ? 'bg-primary-tint' : 'hover:bg-surface'
                            }`}
                          >
                            <td className="py-3 px-4 min-w-[260px] max-w-[440px]">
                              <button
                                type="button"
                                onClick={() => openTaskDetailModal(task)}
                                title={task.title}
                                className={`block max-w-full text-left text-sm font-semibold hover:underline cursor-pointer line-clamp-1 ${
                                  task.status === 'Done'
                                    ? 'line-through text-muted'
                                    : 'text-on-surface'
                                }`}
                              >
                                {task.title}
                              </button>
                              {notePreview && (
                                <p className="text-xs text-muted mt-0.5 line-clamp-1">
                                  {notePreview}
                                </p>
                              )}
                              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-muted">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap ${priorityStyle}`}
                                >
                                  {task.priority}
                                </span>
                                {isLogged && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-success text-white text-[10px] font-semibold whitespace-nowrap">
                                    <CheckCircle2 className="w-3 h-3" />
                                    Logged to Daily Log
                                  </span>
                                )}
                                <span>
                                  {task.source_space_name
                                    ? `Google Chat · ${task.source_space_name}`
                                    : 'Manual Task'}
                                </span>
                                <span>·</span>
                                <span>{formatShortDate(task.created_at)}</span>
                                {safeUrl && (
                                  <>
                                    <span>·</span>
                                    <a
                                      href={safeUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-0.5 hover:text-on-surface underline underline-offset-2"
                                    >
                                      Chat
                                      <ExternalLink className="w-3 h-3" />
                                    </a>
                                  </>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <span className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant font-mono text-xs">
                                {projName || 'General / Ops'}
                              </span>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <StatusChipDropdown
                                ariaLabel={`Change status for ${task.title}`}
                                value={task.status}
                                disabled={isBusy}
                                options={TASK_COLUMN_OPTIONS}
                                onChange={(val) => handleTaskStatusChange(task, val)}
                              />
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={timerBusy || isBusy}
                                  onClick={() => handleToggleTimer(task)}
                                  title={isRunning ? 'Stop timer' : 'Start timer'}
                                  aria-label={isRunning ? 'Stop timer' : 'Start timer'}
                                  className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                                    isRunning
                                      ? 'bg-error text-white hover:opacity-90'
                                      : 'bg-surface-variant hover:bg-primary text-on-surface'
                                  }`}
                                >
                                  {isRunning ? (
                                    <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" aria-hidden="true" />
                                  )}
                                </button>
                                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-surface-container border border-outline font-mono text-xs font-medium tabular-nums text-on-surface">
                                  {isRunning && (
                                    <span
                                      className="w-1.5 h-1.5 rounded-full bg-success animate-pulse shrink-0"
                                      aria-hidden="true"
                                    />
                                  )}
                                  {formatDurationHM(getTaskDisplaySeconds(task))}
                                </span>
                              </div>
                            </td>

                            <td className="py-3 px-4 whitespace-nowrap text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openTaskDetailModal(task)}
                                  title="Edit task"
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
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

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
            )}
          </div>
        )}

        {/* ============================================================
            TAB PANEL 2: CHAT DRAFTS
           ============================================================ */}
        {activeTab === 'drafts' && (
          <div className="p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-headline text-base font-semibold text-on-surface">
                  Pending Google Chat @Mentions
                </h2>
                <p className="text-[13px] text-muted mt-0.5">
                  Private triage queue — move relevant QC requests into Active Tasks or discard
                  non-QC chatter.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {pendingDrafts.length > 0 && (
                  <span className="px-3 py-1 rounded-full bg-primary-tint border border-primary/50 text-on-surface text-xs font-semibold tabular-nums">
                    {pendingDrafts.length} awaiting review
                  </span>
                )}
                {reviewedDrafts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowReviewedDrafts((v) => !v)}
                    className="px-3 py-1.5 rounded-lg border border-outline hover:bg-surface-variant text-xs font-medium text-on-surface-variant cursor-pointer"
                  >
                    {showReviewedDrafts
                      ? 'Hide Reviewed'
                      : `Recently Reviewed (${reviewedDrafts.length})`}
                  </button>
                )}
              </div>
            </div>

            {showDraftsLoading || (draftsLoading && pendingDrafts.length === 0) ? (
              <TableSkeleton rows={3} label="Loading chat drafts…" />
            ) : pendingDrafts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-outline-strong bg-surface py-12 px-6 text-center flex flex-col items-center gap-2">
                <span className="w-10 h-10 rounded-full bg-surface-container border border-outline flex items-center justify-center text-success">
                  <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                </span>
                <h3 className="font-headline text-base font-semibold text-on-surface">
                  All caught up — no pending drafts
                </h3>
                <p className="text-[13px] text-muted max-w-md">
                  New Google Chat @mentions from QC rooms appear here privately so you can move
                  them to tasks or discard non-QC messages.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-outline border border-outline rounded-xl bg-surface-container overflow-hidden">
                {pendingDrafts.map((draft) => {
                  const isBusy = busyDraftId === draft.id;
                  const safeUrl = sanitizeExternalUrl(draft.source_url);
                  const projName = draft.project_id
                    ? projectMap.get(draft.project_id) || 'General / Ops'
                    : 'General / Ops';

                  return (
                    <div
                      key={draft.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-surface transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 mb-1.5">
                          <span className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant font-mono text-[11px] font-medium">
                            {projName}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs text-muted">
                            <MessageSquare className="w-3 h-3 shrink-0" aria-hidden="true" />
                            <span>
                              Google Chat · {draft.source_space_name || 'Workspace'} ·{' '}
                              <strong className="text-on-surface-variant font-medium">
                                {draft.sender_name || 'Member'}
                              </strong>{' '}
                              · {formatAgeFromIso(draft.source_sent_at)} ago
                            </span>
                          </span>
                          {draft.classification_reason && (
                            <span className="px-2 py-0.5 rounded bg-surface-variant/70 text-[11px] text-muted">
                              {draft.classification_reason}
                            </span>
                          )}
                        </div>

                        <p className="text-sm text-on-surface whitespace-pre-wrap break-words leading-relaxed">
                          {draft.raw_message}
                        </p>

                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 mt-1.5 text-xs font-medium text-on-surface-variant hover:text-on-surface underline underline-offset-2"
                          >
                            Open in Chat
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openPromoteModal(draft)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-[13px] font-semibold disabled:opacity-50 cursor-pointer transition-colors"
                        >
                          <Plus className="w-4 h-4" aria-hidden="true" />
                          <span>Move to task</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDiscardDraft(draft)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong text-on-surface-variant hover:text-error hover:bg-error-tint hover:border-error/30 text-[13px] font-medium disabled:opacity-50 cursor-pointer transition-colors"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                          <span>Discard</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Optional Collapsed Recently Reviewed History */}
            {showReviewedDrafts && reviewedDrafts.length > 0 && (
              <div className="border-t border-outline pt-4">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2.5">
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
          </div>
        )}

        {/* ============================================================
            TAB PANEL 3: COMPLETED TODAY
           ============================================================ */}
        {activeTab === 'done' && (
          <div className="p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-headline text-base font-semibold text-on-surface">
                  Completed &amp; Auto-Logged Today
                </h2>
                <p className="text-[13px] text-muted mt-0.5">
                  Every completed task below is synced to today&rsquo;s Daily Work Log under
                  Off-Chat Tasks.
                </p>
              </div>
              <Link
                to="/daily-logs"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-surface-variant hover:bg-outline text-on-surface text-[13px] font-semibold transition-colors"
              >
                <History className="w-4 h-4" aria-hidden="true" />
                <span>View in Daily Logs</span>
              </Link>
            </div>

            {doneTodayTasks.length === 0 ? (
              <div className="rounded-xl border border-dashed border-outline-strong bg-surface py-12 px-6 text-center flex flex-col items-center gap-2">
                <CheckCircle2 className="w-7 h-7 text-success" aria-hidden="true" />
                <h3 className="font-headline text-base font-semibold text-on-surface">
                  No tasks completed yet today
                </h3>
                <p className="text-[13px] text-muted max-w-md">
                  Click &ldquo;Mark Done&rdquo; on any active task (or drag it to Done on the Board)
                  to log it automatically into today&rsquo;s Daily Work Log.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-outline border border-outline rounded-xl bg-surface-container overflow-hidden">
                {doneTodayTasks.map((task) => {
                  const isBusy = busyTaskId === task.id;
                  const projName = task.project_id
                    ? projectMap.get(task.project_id) || 'General / Ops'
                    : 'General / Ops';
                  const completedTime = task.completed_at ? formatTimePill(task.completed_at) : '';

                  return (
                    <div
                      key={task.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-surface transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 mb-1.5">
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-success text-white text-[11px] font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Logged to Daily Log</span>
                          </span>
                          <span className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant font-mono text-[11px] font-medium">
                            {projName}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface border border-outline font-mono text-[11px] font-medium tabular-nums text-on-surface">
                            <Clock className="w-3 h-3 text-muted" aria-hidden="true" />
                            {formatDurationHM(task.total_time_seconds || 0)}
                          </span>
                          <span className="text-xs text-muted tabular-nums">
                            {completedTime ? `Completed at ${completedTime} · ` : ''}
                            {task.source_space_name
                              ? `Google Chat · ${task.source_space_name}`
                              : 'Manual · QC Hub'}
                          </span>
                        </div>
                        <p className="text-sm font-semibold text-on-surface">{task.title}</p>
                        {task.notes && (
                          <p className="text-xs text-muted mt-0.5 line-clamp-2 whitespace-pre-wrap">
                            {task.notes}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleTaskStatusChange(task, 'To Do')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong text-on-surface-variant hover:bg-surface-variant text-[13px] font-medium shrink-0 disabled:opacity-50 cursor-pointer transition-colors"
                      >
                        <Undo2 className="w-4 h-4" aria-hidden="true" />
                        <span>Reopen</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* ============================================================
          MODAL: Convert Draft to Task
         ============================================================ */}
      {promoteDraft && promoteForm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Convert Draft to Task"
          onClick={closePromoteModal}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl bg-surface-container border border-outline rounded-2xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-outline bg-surface-container-low">
              <div className="min-w-0">
                <h2 className="font-headline text-lg font-bold text-on-surface">
                  Convert Draft to Task
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Give this Google Chat message a clear, concise title before adding it to Active
                  Tasks.
                </p>
              </div>
              <button
                type="button"
                onClick={closePromoteModal}
                aria-label="Close modal"
                className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={handleConfirmPromote}
              className="flex-1 overflow-y-auto p-6 flex flex-col gap-4"
            >
              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">
                  Task Title <span className="text-error">*</span>
                </span>
                <input
                  type="text"
                  required
                  autoFocus
                  disabled={savingPromote}
                  value={promoteForm.title}
                  onChange={(e) =>
                    setPromoteForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                  placeholder="Enter a clear, concise task title..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm text-on-surface focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Project</span>
                  <CustomSelect
                    ariaLabel="Project"
                    value={promoteForm.projectId}
                    onChange={(val) =>
                      setPromoteForm((prev) => ({ ...prev, projectId: val }))
                    }
                    options={projectSelectOptions}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Priority</span>
                  <CustomSelect
                    ariaLabel="Priority"
                    value={promoteForm.priority}
                    onChange={(val) =>
                      setPromoteForm((prev) => ({ ...prev, priority: val }))
                    }
                    options={PRIORITY_OPTIONS}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Status</span>
                  <CustomSelect
                    ariaLabel="Status"
                    value={promoteForm.status}
                    onChange={(val) =>
                      setPromoteForm((prev) => ({ ...prev, status: val }))
                    }
                    options={DRAFT_PROMOTE_STATUS_OPTIONS}
                    className="w-full"
                  />
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">
                  Notes{' '}
                  <span className="text-muted font-normal">
                    (pre-filled from Google Chat message)
                  </span>
                </span>
                <textarea
                  rows={5}
                  disabled={savingPromote}
                  value={promoteForm.notes}
                  onChange={(e) =>
                    setPromoteForm((prev) => ({ ...prev, notes: e.target.value }))
                  }
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm text-on-surface whitespace-pre-wrap focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none"
                />
              </label>

              {promoteError && (
                <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-2">
                  {promoteError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-outline">
                <button
                  type="button"
                  disabled={savingPromote}
                  onClick={closePromoteModal}
                  className="px-4 py-2 rounded-lg border border-outline-strong text-sm font-medium text-on-surface-variant hover:bg-surface-variant cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingPromote}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>{savingPromote ? 'Creating…' : 'Create Task'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================
          MODAL: Task Detail / Edit
         ============================================================ */}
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
            className="w-full max-w-2xl bg-surface-container border border-outline rounded-2xl shadow-2xl max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="flex items-start justify-between gap-3 px-6 py-4 border-b border-outline bg-surface-container-low">
              <div className="flex flex-col gap-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                      PRIORITY_BADGE_STYLES[detailTask.priority] || PRIORITY_BADGE_STYLES.Medium
                    }`}
                  >
                    {detailTask.priority}
                  </span>
                  {detailTask.logged_to_daily_log_date && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-success text-white text-[11px] font-semibold tabular-nums">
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
                <span className="text-xs font-semibold text-on-surface">
                  Task Title{' '}
                  {detailTask.logged_to_daily_log_date && (
                    <span className="text-muted font-normal">
                      (Locked — already logged to Daily Log)
                    </span>
                  )}
                </span>
                <textarea
                  rows={3}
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
                  <span className="text-xs font-semibold text-on-surface">Project</span>
                  {detailTask.logged_to_daily_log_date ? (
                    <div className="px-3 py-2 rounded-lg border border-outline bg-surface-variant text-sm text-on-surface-variant">
                      {detailTask.project_id
                        ? projectMap.get(detailTask.project_id) || 'General / Ops'
                        : 'General / Ops'}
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
                  <span className="text-xs font-semibold text-on-surface">Priority</span>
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
                  <span className="text-xs font-semibold text-on-surface">Status</span>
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
                <span className="text-xs font-semibold text-on-surface">Notes</span>
                <textarea
                  rows={3}
                  disabled={savingDetail}
                  value={detailForm.notes}
                  onChange={(e) =>
                    setDetailForm((prev) => ({ ...prev, notes: e.target.value }))
                  }
                  placeholder="Add optional notes, build version, or test links..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm text-on-surface whitespace-pre-wrap focus:border-primary-hover focus:outline-none"
                />
              </label>

              {/* Time Tracking Section */}
              <div className="rounded-xl border border-outline bg-surface p-4 flex flex-col gap-3">
                {/* Summary Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-outline">
                  <div className="flex items-center gap-2.5">
                    <span
                      className="w-8 h-8 rounded-lg bg-surface-container border border-outline flex items-center justify-center text-on-surface shrink-0"
                      aria-hidden="true"
                    >
                      <Clock className="w-4 h-4" />
                    </span>
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted">
                        Total Time Tracked
                      </p>
                      <p className="font-mono text-base font-bold text-on-surface tabular-nums inline-flex items-center gap-1.5">
                        {activeTimer?.task_id === detailTask.id && (
                          <span
                            className="w-2 h-2 rounded-full bg-success animate-pulse shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        {formatDurationHM(getTaskDisplaySeconds(detailTask))}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={timerBusy}
                    onClick={() => handleToggleTimer(detailTask)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold disabled:opacity-50 cursor-pointer transition-colors ${
                      activeTimer?.task_id === detailTask.id
                        ? 'bg-error text-white hover:opacity-90'
                        : 'bg-primary hover:bg-primary-hover text-on-primary'
                    }`}
                  >
                    {activeTimer?.task_id === detailTask.id ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>Stop Timer</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>Start Timer</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Manual Time Entry */}
                <div className="flex flex-wrap items-end gap-2">
                  <label className="w-20 flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-on-surface-variant">Hours</span>
                    <input
                      type="number"
                      min="0"
                      max="24"
                      disabled={savingManualTime}
                      value={manualHours}
                      onChange={(e) => setManualHours(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none font-mono text-xs tabular-nums"
                    />
                  </label>
                  <label className="w-20 flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-on-surface-variant">
                      Minutes
                    </span>
                    <input
                      type="number"
                      min="0"
                      max="59"
                      disabled={savingManualTime}
                      value={manualMinutes}
                      onChange={(e) => setManualMinutes(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none font-mono text-xs tabular-nums"
                    />
                  </label>
                  <label className="flex-1 min-w-[150px] flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-on-surface-variant">
                      Note (optional)
                    </span>
                    <input
                      type="text"
                      disabled={savingManualTime}
                      value={manualNote}
                      onChange={(e) => setManualNote(e.target.value)}
                      placeholder="e.g. Verified staging build"
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={savingManualTime}
                    onClick={handleAddManualTime}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-on-surface text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{savingManualTime ? 'Adding…' : 'Add Time'}</span>
                  </button>
                </div>

                {timeEntryError && (
                  <p className="text-xs text-error bg-error-tint border border-error/20 rounded-lg px-3 py-1.5">
                    {timeEntryError}
                  </p>
                )}

                {/* Session History */}
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-1.5">
                    Session History
                  </p>
                  <div className="divide-y divide-outline border border-outline rounded-lg bg-surface-container max-h-36 overflow-y-auto">
                    {detailTimeLoading ? (
                      <p className="px-3 py-2.5 text-xs text-muted">Loading time entries…</p>
                    ) : detailTimeLogs.length === 0 ? (
                      <p className="px-3 py-2.5 text-xs text-muted">
                        No time entries logged yet.
                      </p>
                    ) : (
                      detailTimeLogs.map((entry) => {
                        const isEntryRunning = entry.ended_at === null;
                        return (
                          <div
                            key={entry.id}
                            className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                                  entry.entry_type === 'timer'
                                    ? 'bg-primary-tint text-on-surface border border-primary/40'
                                    : 'bg-surface-variant text-on-surface-variant'
                                }`}
                              >
                                {entry.entry_type === 'timer' ? 'Timer' : 'Manual'}
                              </span>
                              <span className="text-muted shrink-0 tabular-nums">
                                {formatSessionTimestamp(entry.started_at || entry.created_at)}
                              </span>
                              {entry.note && (
                                <span className="text-on-surface truncate" title={entry.note}>
                                  {entry.note}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              {isEntryRunning ? (
                                <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-success tabular-nums">
                                  <span
                                    className="w-1.5 h-1.5 rounded-full bg-success animate-pulse"
                                    aria-hidden="true"
                                  />
                                  {formatClockHMS(activeElapsedSeconds)}
                                </span>
                              ) : (
                                <span className="font-mono text-xs font-medium text-on-surface tabular-nums">
                                  {formatDurationHM(entry.duration_seconds)}
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={deletingTimeLogId === entry.id}
                                onClick={() => handleDeleteTimeLog(entry)}
                                title="Remove time entry"
                                aria-label="Remove time entry"
                                className="p-1 rounded text-on-surface-variant hover:text-error hover:bg-error-tint disabled:opacity-50 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-surface border border-outline px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {detailTask.source_space_name ? (
                    <span className="inline-flex items-center gap-1.5 text-on-surface-variant">
                      <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                      Google Chat ·{' '}
                      <strong className="text-on-surface">{detailTask.source_space_name}</strong>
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

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline">
                <div>
                  {!detailTask.logged_to_daily_log_date ? (
                    confirmDeleteTaskId === detailTask.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyTaskId === detailTask.id}
                          onClick={() => handleDeleteTask(detailTask)}
                          className="px-3 py-1.5 rounded-lg bg-error text-white text-xs font-semibold cursor-pointer"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTaskId(null)}
                          className="px-2.5 py-1.5 rounded-lg border border-outline-strong text-xs text-on-surface-variant cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTaskId(detailTask.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline hover:bg-error-tint hover:text-error hover:border-error/30 text-xs font-medium text-on-surface-variant cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </button>
                    )
                  ) : (
                    <span className="inline-flex items-center gap-1 text-xs text-muted">
                      <Lock className="w-3.5 h-3.5" />
                      Logged tasks cannot be deleted
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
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
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================
          MODAL: New Manual QC Task
         ============================================================ */}
      {newTaskModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New QC Task"
          onClick={() => setNewTaskModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-surface-container border border-outline rounded-2xl p-6 shadow-2xl"
          >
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
                <span className="text-xs font-semibold text-on-surface">Task Title</span>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Retest GST tax rounding on Beta build..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm focus:border-primary-hover focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Project</span>
                  <CustomSelect
                    ariaLabel="Project"
                    value={newTaskProjectId}
                    onChange={setNewTaskProjectId}
                    options={projectSelectOptions}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Priority</span>
                  <CustomSelect
                    ariaLabel="Priority"
                    value={newTaskPriority}
                    onChange={setNewTaskPriority}
                    options={PRIORITY_OPTIONS}
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="text-xs font-semibold text-on-surface">Status</span>
                  <CustomSelect
                    ariaLabel="Status"
                    value={newTaskStatus}
                    onChange={setNewTaskStatus}
                    options={DRAFT_PROMOTE_STATUS_OPTIONS}
                    className="w-full"
                  />
                </div>
              </div>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-semibold text-on-surface">Notes (optional)</span>
                <textarea
                  rows={3}
                  value={newTaskNotes}
                  onChange={(e) => setNewTaskNotes(e.target.value)}
                  placeholder="Build version, test account, or reference link..."
                  className="px-3 py-2 rounded-lg border border-outline-strong bg-surface text-sm focus:border-primary-hover focus:outline-none"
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
