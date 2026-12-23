import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  FileText,
  GripVertical,
  History,
  Kanban,
  LayoutList,
  Lock,
  MessageSquare,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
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
import {
  buildTimeReportSummaryText,
  copyTextToClipboard,
  formatClockHMS,
  formatDurationHM,
  formatSessionTimestamp,
  getLocalDateKey,
  getLocalDayBoundsIso,
  getReportDateRange,
  groupTimeLogsForReport,
  MAX_DURATION_SECONDS,
  MAX_NOTE_LENGTH,
  validateManualTimeEntry,
} from '../utils/timeTracking';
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
const PAUSED_TIMER_STORAGE_PREFIX = 'qc-hub:paused-timer';

function readInitialViewMode() {
  try {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return saved === 'list' || saved === 'kanban' ? saved : 'list';
  } catch {
    return 'list';
  }
}

function getPausedTimerStorageKey(userId) {
  return `${PAUSED_TIMER_STORAGE_PREFIX}:${userId || 'anon'}`;
}

function readPausedTimer(userId) {
  if (!userId) return null;
  try {
    const raw = window.localStorage.getItem(getPausedTimerStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.taskId !== 'string' || !parsed.taskId) return null;
    const accumulatedSeconds = Math.max(
      0,
      Math.min(MAX_DURATION_SECONDS, Math.floor(Number(parsed.accumulatedSeconds) || 0))
    );
    return {
      taskId: parsed.taskId,
      accumulatedSeconds,
      pausedAt: typeof parsed.pausedAt === 'string' ? parsed.pausedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writePausedTimer(userId, value) {
  if (!userId) return;
  try {
    const key = getPausedTimerStorageKey(userId);
    if (!value) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage errors (private browsing / quota)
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
  return getLocalDateKey();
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

  // Active workspace tab: 'active' | 'drafts' | 'done' | 'report'
  const [activeTab, setActiveTab] = useState('active');
  const [lastReviewedAt, setLastReviewedAt] = useState(() => new Date());
  const [refreshing, setRefreshing] = useState(false);

  // Time Report state
  const [reportRangeType, setReportRangeType] = useState('today'); // 'today' | 'yesterday' | 'week' | 'custom'
  const [reportCustomDate, setReportCustomDate] = useState(() => getLocalDateKey());
  const [expandedReportKeys, setExpandedReportKeys] = useState(() => ({}));
  const [reportCopied, setReportCopied] = useState(false);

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
  const [pausedTimer, setPausedTimer] = useState(null); // { taskId, accumulatedSeconds, pausedAt }
  const [timerAccumulatedSeconds, setTimerAccumulatedSeconds] = useState(0);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [timerBusy, setTimerBusy] = useState(false);
  const timerActionLockRef = useRef(false);
  const [detailTimeLogs, setDetailTimeLogs] = useState([]);
  const [detailTimeLoading, setDetailTimeLoading] = useState(false);
  const [manualHours, setManualHours] = useState('0');
  const [manualMinutes, setManualMinutes] = useState('30');
  const [manualNote, setManualNote] = useState('');
  const [isSubmittingTime, setIsSubmittingTime] = useState(false);
  const manualSubmitLockRef = useRef(false);
  const [deletingTimeLogId, setDeletingTimeLogId] = useState(null);
  const [timeEntryError, setTimeEntryError] = useState('');

  // Inline Edit Logged Time Entry state (shared by Session History & Time Report Details)
  const [editingSessionId, setEditingSessionId] = useState(null);
  const [editingSessionSource, setEditingSessionSource] = useState(null); // 'modal' | 'report'
  const [editSessionHours, setEditSessionHours] = useState('0');
  const [editSessionMinutes, setEditSessionMinutes] = useState('0');
  const [editSessionNote, setEditSessionNote] = useState('');
  const [editSessionError, setEditSessionError] = useState('');
  const [savingSessionEdit, setSavingSessionEdit] = useState(false);
  const sessionEditLockRef = useRef(false);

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

  // Hydrate any locally saved paused timer session on mount / user switch
  useEffect(() => {
    if (!profile?.id) {
      setPausedTimer(null);
      return;
    }
    setPausedTimer(readPausedTimer(profile.id));
  }, [profile?.id]);

  // Live 1-second tick only while a timer is actively running
  useEffect(() => {
    if (!activeTimer) return undefined;
    setNowTick(Date.now());
    const intervalId = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [activeTimer]);

  // Reset copy button label on unmount
  useEffect(() => {
    if (!reportCopied) return undefined;
    const tId = window.setTimeout(() => setReportCopied(false), 1500);
    return () => window.clearTimeout(tId);
  }, [reportCopied]);

  const todayKey = getLocalDateKey();
  const reportRange = useMemo(
    () => getReportDateRange(reportRangeType, reportCustomDate),
    [reportRangeType, reportCustomDate]
  );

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
      if (running) {
        // A running timer in Supabase takes precedence over any stale paused state
        setPausedTimer((prev) => {
          if (prev && prev.taskId !== running.task_id) {
            writePausedTimer(profile.id, null);
            return null;
          }
          return prev;
        });
      }
      return running;
    },
    [profile?.id],
    Boolean(canManage && profile?.id)
  );

  // Today's saved time logs (Asia/Kolkata day boundaries) for header pill & List View "today" readouts
  const {
    data: todayTimeLogs,
    refetch: refetchTodayLogs,
  } = useDedupedQuery(
    profile?.id ? `tasks:today_time_logs:${profile.id}:${todayKey}` : 'tasks:today_time_logs:none',
    async () => {
      if (!profile?.id) return [];
      const { startIso, endIso } = getLocalDayBoundsIso(todayKey, todayKey);
      const { data, error } = await supabase
        .from('qc_task_time_logs')
        .select('id, task_id, started_at, ended_at, duration_seconds, entry_type')
        .eq('owner_user_id', profile.id)
        .gte('started_at', startIso)
        .lte('started_at', endIso)
        .order('started_at', { ascending: false })
        .limit(500);
      if (error) throw error;
      return data || [];
    },
    [profile?.id, todayKey],
    Boolean(canManage && profile?.id)
  );

  // Time Report query joined with qc_tasks for the selected local-timezone range
  const {
    data: reportTimeLogs,
    loading: reportLoading,
    error: reportError,
    refetch: refetchReportLogs,
  } = useDedupedQuery(
    profile?.id
      ? `tasks:report_time_logs:${profile.id}:${reportRange.startDateKey}:${reportRange.endDateKey}`
      : 'tasks:report_time_logs:none',
    async () => {
      if (!profile?.id) return [];
      const { data, error } = await supabase
        .from('qc_task_time_logs')
        .select(
          'id, task_id, owner_user_id, started_at, ended_at, duration_seconds, entry_type, note, created_at, qc_tasks ( id, title, project_id )'
        )
        .eq('owner_user_id', profile.id)
        .gte('started_at', reportRange.startIso)
        .lte('started_at', reportRange.endIso)
        .order('started_at', { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data || [];
    },
    [profile?.id, reportRange.startDateKey, reportRange.endDateKey],
    Boolean(canManage && profile?.id)
  );

  const activeElapsedSeconds = useMemo(() => {
    if (!activeTimer?.started_at) return 0;
    const startedMs = Date.parse(activeTimer.started_at);
    if (Number.isNaN(startedMs)) return 0;
    return Math.max(0, Math.floor((nowTick - startedMs) / 1000));
  }, [activeTimer, nowTick]);

  const tasksById = useMemo(() => {
    const map = new Map();
    for (const t of tasks || []) map.set(t.id, t);
    return map;
  }, [tasks]);

  const pillTaskId = activeTimer?.task_id || pausedTimer?.taskId || null;
  const isTimerPaused = !activeTimer && Boolean(pausedTimer?.taskId);
  const pillTask = useMemo(
    () => (pillTaskId ? tasksById.get(pillTaskId) || null : null),
    [pillTaskId, tasksById]
  );

  const pillDisplaySeconds = useMemo(() => {
    if (activeTimer) {
      return timerAccumulatedSeconds + activeElapsedSeconds;
    }
    if (pausedTimer) {
      return pausedTimer.accumulatedSeconds;
    }
    return 0;
  }, [activeTimer, pausedTimer, timerAccumulatedSeconds, activeElapsedSeconds]);

  const todaySecondsByTask = useMemo(() => {
    const map = new Map();
    for (const row of todayTimeLogs || []) {
      if (row.ended_at === null) continue;
      const secs = Math.max(0, Math.floor(Number(row.duration_seconds) || 0));
      map.set(row.task_id, (map.get(row.task_id) || 0) + secs);
    }
    return map;
  }, [todayTimeLogs]);

  const allTodaySeconds = useMemo(() => {
    let sum = 0;
    for (const secs of todaySecondsByTask.values()) sum += secs;
    if (activeTimer) {
      const startedDay = getLocalDateKey(activeTimer.started_at);
      if (startedDay === todayKey) {
        sum += activeElapsedSeconds;
      }
    }
    return sum;
  }, [todaySecondsByTask, activeTimer, activeElapsedSeconds, todayKey]);

  function getTaskDisplaySeconds(task) {
    const base = Math.max(0, Number(task?.total_time_seconds) || 0);
    if (activeTimer && activeTimer.task_id === task?.id) {
      return base + activeElapsedSeconds;
    }
    return base;
  }

  function getTaskTodaySeconds(task) {
    if (!task?.id) return 0;
    const saved = todaySecondsByTask.get(task.id) || 0;
    if (activeTimer && activeTimer.task_id === task.id) {
      const startedDay = getLocalDateKey(activeTimer.started_at);
      if (startedDay === todayKey) {
        return saved + activeElapsedSeconds;
      }
    }
    return saved;
  }

  async function refreshTimeState(taskIdForModal = null) {
    const jobs = [refetchTasks(), refetchTodayLogs(), refetchReportLogs()];
    if (taskIdForModal) {
      jobs.push(loadTaskTimeLogs(taskIdForModal));
    }
    await Promise.all(jobs);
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

  async function closeRunningTimerRow(timerToStop) {
    if (!timerToStop?.id) return { elapsedSeconds: 0, wasCapped: false };
    const startedMs = Date.parse(timerToStop.started_at);
    const nowMs = Date.now();
    const safeEndMs = Number.isNaN(startedMs) ? nowMs : Math.max(startedMs, nowMs);
    const rawElapsed = Number.isNaN(startedMs)
      ? 1
      : Math.max(1, Math.floor((safeEndMs - startedMs) / 1000));
    const wasCapped = rawElapsed > MAX_DURATION_SECONDS;
    const clampedSeconds = Math.min(MAX_DURATION_SECONDS, rawElapsed);
    const endedAtIso = new Date(safeEndMs).toISOString();

    const { error: stopErr } = await supabase
      .from('qc_task_time_logs')
      .update({
        ended_at: endedAtIso,
        duration_seconds: clampedSeconds,
      })
      .eq('id', timerToStop.id);
    if (stopErr) throw stopErr;

    setActiveTimer((prev) => (prev?.id === timerToStop.id ? null : prev));
    return { elapsedSeconds: clampedSeconds, wasCapped };
  }

  function clearPausedTimerState() {
    setPausedTimer(null);
    setTimerAccumulatedSeconds(0);
    if (profile?.id) writePausedTimer(profile.id, null);
  }

  async function startFreshTimerRow(task, baseAccumulatedSeconds = 0) {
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

    if (insErr) {
      if (insErr.code === '23505') {
        await refetchActiveTimer();
        throw new Error('Another timer is already running in a different tab. Synced now.');
      }
      throw insErr;
    }

    setPausedTimer(null);
    if (profile?.id) writePausedTimer(profile.id, null);
    setTimerAccumulatedSeconds(baseAccumulatedSeconds);
    setActiveTimer(createdLog);
    setNowTick(Date.now());
    return createdLog;
  }

  async function handlePauseActiveTimer() {
    if (!canManage || !profile?.id || !activeTimer || timerActionLockRef.current) return;
    timerActionLockRef.current = true;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');

    try {
      const taskId = activeTimer.task_id;
      const { elapsedSeconds, wasCapped } = await closeRunningTimerRow(activeTimer);
      const nextPaused = {
        taskId,
        accumulatedSeconds: Math.min(
          MAX_DURATION_SECONDS,
          timerAccumulatedSeconds + elapsedSeconds
        ),
        pausedAt: new Date().toISOString(),
      };
      setPausedTimer(nextPaused);
      setTimerAccumulatedSeconds(nextPaused.accumulatedSeconds);
      writePausedTimer(profile.id, nextPaused);

      await refreshTimeState(detailTaskId === taskId ? taskId : null);

      const targetTask = tasksById.get(taskId);
      const label = targetTask?.title ? `"${targetTask.title}"` : 'task';
      setActionNotice(
        wasCapped
          ? `Paused ${label} (session capped at 24h 00m).`
          : `Paused timer on ${label} — saved +${formatDurationHM(elapsedSeconds)}.`
      );
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't pause the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
      timerActionLockRef.current = false;
    }
  }

  async function handleResumePausedTimer() {
    if (!canManage || !profile?.id || !pausedTimer?.taskId || timerActionLockRef.current) return;
    const targetTask = tasksById.get(pausedTimer.taskId);
    if (!targetTask) {
      clearPausedTimerState();
      return;
    }

    timerActionLockRef.current = true;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');

    try {
      await startFreshTimerRow(targetTask, pausedTimer.accumulatedSeconds);
      await refreshTimeState(detailTaskId === targetTask.id ? targetTask.id : null);
      setActionNotice(`Resumed timer for "${targetTask.title}".`);
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't resume the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
      timerActionLockRef.current = false;
    }
  }

  async function handleStopActiveTimer() {
    if ((!activeTimer && !pausedTimer) || timerActionLockRef.current) return;
    timerActionLockRef.current = true;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');

    try {
      if (activeTimer) {
        const taskId = activeTimer.task_id;
        const { elapsedSeconds, wasCapped } = await closeRunningTimerRow(activeTimer);
        clearPausedTimerState();
        await refreshTimeState(detailTaskId === taskId ? taskId : null);
        const targetTask = tasksById.get(taskId);
        const label = targetTask?.title ? `"${targetTask.title}"` : 'task';
        setActionNotice(
          wasCapped
            ? `Stopped timer on ${label} (session capped at 24h 00m).`
            : `Stopped timer on ${label} (+${formatDurationHM(elapsedSeconds)}).`
        );
      } else if (pausedTimer) {
        const taskId = pausedTimer.taskId;
        clearPausedTimerState();
        await refreshTimeState(detailTaskId === taskId ? taskId : null);
        const targetTask = tasksById.get(taskId);
        const label = targetTask?.title ? `"${targetTask.title}"` : 'task';
        setActionNotice(`Stopped and saved session for ${label}.`);
      }
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't stop the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
      timerActionLockRef.current = false;
    }
  }

  async function handleToggleTimer(task) {
    if (!canManage || !profile?.id || !task?.id || timerActionLockRef.current) return;

    // Clicking Pause on the actively running task
    if (activeTimer && activeTimer.task_id === task.id) {
      await handlePauseActiveTimer();
      return;
    }

    // Clicking Play on the currently paused task resumes it seamlessly
    if (!activeTimer && pausedTimer?.taskId === task.id) {
      await handleResumePausedTimer();
      return;
    }

    timerActionLockRef.current = true;
    setTimerBusy(true);
    setActionError('');
    setTimeEntryError('');

    try {
      // Single active timer rule: cleanly close & save any previously running timer first
      if (activeTimer) {
        await closeRunningTimerRow(activeTimer);
      }
      clearPausedTimerState();

      await startFreshTimerRow(task, 0);
      await refreshTimeState(detailTaskId === task.id ? task.id : null);
      setActionNotice(`Started timer for "${task.title}".`);
    } catch (err) {
      setActionError(
        getFriendlyErrorMessage(err, "Couldn't update the timer right now. Please try again.")
      );
    } finally {
      setTimerBusy(false);
      timerActionLockRef.current = false;
    }
  }

  async function handleAddManualTime() {
    if (
      !canManage ||
      !profile?.id ||
      !detailTask?.id ||
      isSubmittingTime ||
      manualSubmitLockRef.current
    ) {
      return;
    }

    const validation = validateManualTimeEntry(manualHours, manualMinutes, manualNote);
    if (!validation.valid) {
      setTimeEntryError(validation.error);
      return;
    }

    manualSubmitLockRef.current = true;
    setIsSubmittingTime(true);
    setTimeEntryError('');
    setActionError('');

    try {
      const nowIso = new Date().toISOString();
      const { error: insErr } = await supabase.from('qc_task_time_logs').insert({
        task_id: detailTask.id,
        owner_user_id: profile.id,
        started_at: nowIso,
        ended_at: nowIso,
        duration_seconds: validation.durationSeconds,
        entry_type: 'manual',
        note: validation.note,
      });
      if (insErr) throw insErr;

      // Server-side trigger recalculates public.qc_tasks.total_time_seconds automatically
      await refreshTimeState(detailTask.id);
      setManualHours('0');
      setManualMinutes('30');
      setManualNote('');
      setActionNotice(
        `Added ${formatDurationHM(validation.durationSeconds)} to "${detailTask.title}".`
      );
    } catch (err) {
      setTimeEntryError(
        getFriendlyErrorMessage(err, "Couldn't add manual time right now. Please try again.")
      );
    } finally {
      setIsSubmittingTime(false);
      manualSubmitLockRef.current = false;
    }
  }

  function openEditSession(session, source) {
    if (!canManage || !session?.id) return;
    const endedAt = session.ended_at !== undefined ? session.ended_at : session.endedAt;
    if (session.isRunning || endedAt === null || endedAt === undefined) return;
    const rawSecs =
      session.duration_seconds !== undefined ? session.duration_seconds : session.durationSeconds;
    const totalSecs = Math.max(0, Math.floor(Number(rawSecs) || 0));
    const h = Math.floor(totalSecs / 3600);
    const m = Math.floor((totalSecs % 3600) / 60);
    setEditingSessionId(session.id);
    setEditingSessionSource(source);
    setEditSessionHours(String(h));
    setEditSessionMinutes(String(m));
    setEditSessionNote(session.note || '');
    setEditSessionError('');
  }

  function cancelEditSession() {
    if (savingSessionEdit) return;
    setEditingSessionId(null);
    setEditingSessionSource(null);
    setEditSessionError('');
  }

  async function handleSaveEditSession(session) {
    if (
      !canManage ||
      !profile?.id ||
      !session?.id ||
      savingSessionEdit ||
      sessionEditLockRef.current
    ) {
      return;
    }

    const endedAt = session.ended_at !== undefined ? session.ended_at : session.endedAt;
    if (session.isRunning || endedAt === null || endedAt === undefined) {
      setEditSessionError('Stop the active timer first before editing this entry.');
      return;
    }

    const validation = validateManualTimeEntry(
      editSessionHours,
      editSessionMinutes,
      editSessionNote
    );
    if (!validation.valid) {
      setEditSessionError(validation.error);
      return;
    }

    const startedAt = session.started_at || session.startedAt || session.created_at;
    const startedMs = Date.parse(startedAt);
    if (Number.isNaN(startedMs)) {
      setEditSessionError('Could not read the start time for this entry.');
      return;
    }

    const recalculatedEndedAt = new Date(
      startedMs + validation.durationSeconds * 1000
    ).toISOString();
    const targetTaskId = session.task_id || session.taskId || null;

    sessionEditLockRef.current = true;
    setSavingSessionEdit(true);
    setEditSessionError('');
    setTimeEntryError('');
    setActionError('');

    try {
      const { error: updErr } = await supabase
        .from('qc_task_time_logs')
        .update({
          duration_seconds: validation.durationSeconds,
          ended_at: recalculatedEndedAt,
          note: validation.note,
        })
        .eq('id', session.id)
        .eq('owner_user_id', profile.id)
        .select('id, task_id, duration_seconds, ended_at, note')
        .single();
      if (updErr) throw updErr;

      setEditingSessionId(null);
      setEditingSessionSource(null);
      setEditSessionError('');

      // DB trigger recalculates public.qc_tasks.total_time_seconds automatically
      await refreshTimeState(detailTaskId && targetTaskId === detailTaskId ? detailTaskId : null);
      setActionNotice(`Updated time entry to ${formatDurationHM(validation.durationSeconds)}.`);
    } catch (err) {
      setEditSessionError(
        getFriendlyErrorMessage(err, "Couldn't update this time entry. Please try again.")
      );
    } finally {
      setSavingSessionEdit(false);
      sessionEditLockRef.current = false;
    }
  }

  function renderInlineSessionEditor(session, compact = false) {
    return (
      <div
        role="group"
        aria-label="Edit time entry"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelEditSession();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            handleSaveEditSession(session);
          }
        }}
        className={`w-full rounded-lg border border-primary/60 bg-primary-tint/50 ${
          compact ? 'p-2' : 'p-2.5'
        } flex flex-col gap-2`}
      >
        <div className="flex flex-wrap items-end gap-2">
          <label className="w-16 flex flex-col gap-0.5">
            <span className="text-[10px] font-semibold text-on-surface-variant">Hours</span>
            <input
              type="number"
              min="0"
              max="24"
              step="1"
              autoFocus
              disabled={savingSessionEdit}
              value={editSessionHours}
              onChange={(e) => {
                setEditSessionHours(e.target.value);
                if (editSessionError) setEditSessionError('');
              }}
              className="w-full px-2 py-1 rounded bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none font-mono text-xs tabular-nums"
            />
          </label>
          <label className="w-16 flex flex-col gap-0.5">
            <span className="text-[10px] font-semibold text-on-surface-variant">Minutes</span>
            <input
              type="number"
              min="0"
              max="59"
              step="1"
              disabled={savingSessionEdit}
              value={editSessionMinutes}
              onChange={(e) => {
                setEditSessionMinutes(e.target.value);
                if (editSessionError) setEditSessionError('');
              }}
              className="w-full px-2 py-1 rounded bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none font-mono text-xs tabular-nums"
            />
          </label>
          <label className="flex-1 min-w-[140px] flex flex-col gap-0.5">
            <span className="text-[10px] font-semibold text-on-surface-variant flex items-center justify-between gap-1">
              <span>Note</span>
              <span className="font-mono text-[10px] text-muted tabular-nums">
                {editSessionNote.length}/{MAX_NOTE_LENGTH}
              </span>
            </span>
            <input
              type="text"
              maxLength={MAX_NOTE_LENGTH}
              disabled={savingSessionEdit}
              value={editSessionNote}
              onChange={(e) => {
                setEditSessionNote(e.target.value);
                if (editSessionError) setEditSessionError('');
              }}
              placeholder="Optional note..."
              className="w-full px-2.5 py-1 rounded bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none text-xs"
            />
          </label>
          <div className="inline-flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={savingSessionEdit}
              onClick={() => handleSaveEditSession(session)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
            >
              <Check className="w-3 h-3" aria-hidden="true" />
              <span>{savingSessionEdit ? 'Saving…' : 'Save'}</span>
            </button>
            <button
              type="button"
              disabled={savingSessionEdit}
              onClick={cancelEditSession}
              className="px-2.5 py-1 rounded bg-surface-container border border-outline-strong hover:bg-surface-variant text-on-surface-variant text-[11px] font-medium disabled:opacity-50 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>

        {editSessionError && (
          <p className="text-[11px] text-error bg-error-tint border border-error/20 rounded px-2 py-1">
            {editSessionError}
          </p>
        )}
      </div>
    );
  }

  async function handleDeleteTimeLog(entry) {
    if (!canManage || !profile?.id || !entry?.id || deletingTimeLogId) return;
    setDeletingTimeLogId(entry.id);
    setTimeEntryError('');
    setActionError('');

    try {
      const { error: delErr } = await supabase
        .from('qc_task_time_logs')
        .delete()
        .eq('id', entry.id)
        .eq('owner_user_id', profile.id);
      if (delErr) throw delErr;

      if (activeTimer?.id === entry.id) {
        setActiveTimer(null);
        clearPausedTimerState();
      }
      if (editingSessionId === entry.id) {
        setEditingSessionId(null);
        setEditingSessionSource(null);
        setEditSessionError('');
      }

      const targetTaskId = entry.task_id || entry.taskId || detailTaskId;
      // Server-side trigger recalculates public.qc_tasks.total_time_seconds automatically
      await refreshTimeState(detailTaskId && targetTaskId === detailTaskId ? detailTaskId : null);
      setActionNotice('Removed time entry.');
    } catch (err) {
      const msg = getFriendlyErrorMessage(
        err,
        "Couldn't remove this time entry. Please try again."
      );
      if (detailTaskId) setTimeEntryError(msg);
      else setActionError(msg);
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
        // Auto-stop running timer (or clear paused timer) on this task before completing
        if (activeTimer && activeTimer.task_id === task.id) {
          await closeRunningTimerRow(activeTimer);
          clearPausedTimerState();
        } else if (pausedTimer && pausedTimer.taskId === task.id) {
          clearPausedTimerState();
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
    setEditingSessionId(null);
    setEditingSessionSource(null);
    setEditSessionError('');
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
    setEditingSessionId(null);
    setEditingSessionSource(null);
    setEditSessionError('');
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
          await closeRunningTimerRow(activeTimer);
          clearPausedTimerState();
        } else if (pausedTimer && pausedTimer.taskId === detailTask.id) {
          clearPausedTimerState();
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
        clearPausedTimerState();
      } else if (pausedTimer?.taskId === task.id) {
        clearPausedTimerState();
      }
      setConfirmDeleteTaskId(null);
      if (detailTaskId === task.id) {
        setDetailTaskId(null);
        setDetailForm(null);
      }
      setActionNotice(`Removed task "${task.title}".`);
      await Promise.all([refetchTasks(), refetchTodayLogs(), refetchReportLogs()]);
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
      await Promise.all([
        refetchDrafts(),
        refetchTasks(),
        refetchActiveTimer(),
        refetchTodayLogs(),
        refetchReportLogs(),
      ]);
      setLastReviewedAt(new Date());
      notifyDraftCountChanged();
    } finally {
      setRefreshing(false);
    }
  }

  const reportData = useMemo(
    () =>
      groupTimeLogsForReport({
        logs: reportTimeLogs || [],
        tasksById,
        projectMap,
        activeTimer,
        activeElapsedSeconds,
        startDateKey: reportRange.startDateKey,
        endDateKey: reportRange.endDateKey,
      }),
    [
      reportTimeLogs,
      tasksById,
      projectMap,
      activeTimer,
      activeElapsedSeconds,
      reportRange.startDateKey,
      reportRange.endDateKey,
    ]
  );

  async function handleCopyReportSummary() {
    setActionError('');
    const summaryText = buildTimeReportSummaryText(reportData.rows, reportData.totalSeconds);
    const copied = await copyTextToClipboard(summaryText);
    if (copied) {
      setReportCopied(true);
    } else {
      setActionError("Couldn't copy the summary automatically. Please select and copy the rows manually.");
    }
  }

  function handleToggleReportDetails(rowKey) {
    setExpandedReportKeys((prev) => ({
      ...prev,
      [rowKey]: !prev[rowKey],
    }));
  }

  const tabs = [
    { key: 'active', label: 'Active Tasks', count: activeTasksCount },
    { key: 'drafts', label: 'Chat Drafts', count: pendingDrafts.length },
    { key: 'done', label: 'Completed Today', count: doneTodayTasks.length },
    { key: 'report', label: 'Time Report', isReport: true },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* Header matching Stitch Design */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-headline text-2xl font-bold text-on-surface tracking-tight">
              Tasks &amp; Drafts
            </h1>
            <button
              type="button"
              onClick={() => setActiveTab('report')}
              title="Jump to Time Report"
              className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surface-container border border-outline hover:border-primary text-on-surface transition-colors shadow-[0_1px_2px_rgba(17,24,39,0.04)] cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-primary shrink-0" aria-hidden="true" />
              <span className="font-mono text-xs font-medium text-on-surface-variant tabular-nums">
                Today: {formatDurationHM(allTodaySeconds)} logged
              </span>
            </button>
          </div>
          <p className="text-sm text-muted mt-1">
            Triage Google Chat @mentions, track time on active QC tasks, and auto-log completed
            work.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Compact Live Timer Pill (visible while a timer is running or paused) */}
          {pillTaskId && (
            <div className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-full bg-primary-tint border border-primary text-on-surface shadow-[0_1px_2px_rgba(17,24,39,0.05)]">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isTimerPaused ? 'bg-amber-500' : 'bg-success animate-pulse'
                }`}
                aria-hidden="true"
              />
              <button
                type="button"
                onClick={() => pillTask && openTaskDetailModal(pillTask)}
                title={pillTask?.title || 'Active timer task'}
                className="text-[11px] font-semibold text-on-surface max-w-[140px] truncate hover:underline cursor-pointer"
              >
                Working on: {pillTask?.title || 'Loading task…'}
              </button>
              <span className="font-mono text-xs font-medium text-on-surface tabular-nums px-1.5 py-0.5 rounded bg-surface-container border border-outline">
                {formatClockHMS(pillDisplaySeconds)}
              </span>
              <button
                type="button"
                disabled={timerBusy}
                onClick={isTimerPaused ? handleResumePausedTimer : handlePauseActiveTimer}
                title={isTimerPaused ? 'Resume timer' : 'Pause active timer'}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary hover:bg-primary-hover text-on-primary text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              >
                {isTimerPaused ? (
                  <>
                    <Play className="w-3 h-3 fill-current" aria-hidden="true" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3 fill-current" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={timerBusy}
                onClick={handleStopActiveTimer}
                title="Stop and save timer"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-surface-container border border-outline-strong hover:bg-surface-variant text-on-surface text-[11px] font-semibold transition-colors disabled:opacity-50 cursor-pointer"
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
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-on-primary text-sm font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.06)] cursor-pointer transition-colors whitespace-nowrap"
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

      {/* Focused 4-Tab Workspace Card */}
      <section
        aria-label="Tasks and Drafts Workspace"
        className="bg-surface-container text-on-surface border border-outline rounded-xl shadow-[0_1px_3px_rgba(17,24,39,0.04),0_4px_12px_rgba(17,24,39,0.03)] flex flex-col"
      >
        {/* Top Tab Bar + Last Reviewed Meta */}
        <div className="px-5 pt-3 border-b border-outline flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="Workspace Sections" className="flex items-center gap-5 overflow-x-auto">
            {tabs.map((tab) => {
              const isSelected = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  role="tab"
                  aria-selected={isSelected}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`pb-3 border-b-2 inline-flex items-center gap-1.5 text-sm transition-colors cursor-pointer whitespace-nowrap ${
                    isSelected
                      ? 'border-primary text-on-surface font-semibold'
                      : 'border-transparent text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {tab.isReport && <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />}
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
                        isSelected
                          ? 'bg-primary-tint border border-primary/50 text-on-surface'
                          : 'bg-surface-variant text-on-surface-variant'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={refreshing}
            title="Refresh drafts, tasks, and time logs"
            className="pb-3 inline-flex items-center gap-1.5 text-xs text-muted hover:text-on-surface tabular-nums whitespace-nowrap cursor-pointer transition-colors disabled:opacity-60"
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
                                    ? 'border-2 border-primary ring-2 ring-primary/30'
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
                                      title={isRunning ? 'Pause timer' : 'Start timer'}
                                      aria-label={isRunning ? 'Pause timer' : 'Start timer'}
                                      className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                                        isRunning
                                          ? 'bg-primary text-on-primary shadow-[0_1px_2px_rgba(17,24,39,0.10)]'
                                          : 'bg-surface-variant hover:bg-primary text-on-surface'
                                      }`}
                                    >
                                      {isRunning ? (
                                        <Pause className="w-3 h-3 fill-current" aria-hidden="true" />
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
                              <div className="inline-flex items-center gap-2.5">
                                <button
                                  type="button"
                                  disabled={timerBusy || isBusy}
                                  onClick={() => handleToggleTimer(task)}
                                  title={isRunning ? 'Pause timer' : 'Start timer'}
                                  aria-label={isRunning ? 'Pause timer' : 'Start timer'}
                                  className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                                    isRunning
                                      ? 'bg-primary text-on-primary shadow-[0_1px_2px_rgba(17,24,39,0.10)]'
                                      : 'bg-surface-variant hover:bg-primary text-on-surface'
                                  }`}
                                >
                                  {isRunning ? (
                                    <Pause className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" aria-hidden="true" />
                                  )}
                                </button>
                                <div className="flex flex-col leading-tight">
                                  <span className="font-mono text-xs font-bold text-on-surface tabular-nums">
                                    {formatDurationHM(getTaskTodaySeconds(task))} today
                                  </span>
                                  <span className="font-mono text-[11px] text-muted tabular-nums">
                                    {formatDurationHM(getTaskDisplaySeconds(task))} total
                                  </span>
                                </div>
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
        {/* ============================================================
            TAB PANEL 4: TIME REPORT (Weekly Payroll Portal Updates)
           ============================================================ */}
        {activeTab === 'report' && (
          <div className="p-6 flex flex-col gap-4">
            {/* Top Control Row */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Date range filter"
                  className="inline-flex items-center p-1 rounded-lg bg-surface-variant border border-outline"
                >
                  {[
                    { key: 'today', label: 'Today' },
                    { key: 'yesterday', label: 'Yesterday' },
                    { key: 'week', label: 'This Week' },
                  ].map((item) => {
                    const isActive = reportRangeType === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setReportRangeType(item.key)}
                        className={`px-3 py-1 rounded-md text-xs transition-colors cursor-pointer whitespace-nowrap ${
                          isActive
                            ? 'bg-primary text-on-primary font-semibold shadow-[0_1px_2px_rgba(17,24,39,0.08)]'
                            : 'text-on-surface-variant hover:text-on-surface font-medium'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <input
                  type="date"
                  aria-label="Custom report date"
                  value={reportCustomDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setReportCustomDate(nextDate);
                    if (nextDate) setReportRangeType('custom');
                  }}
                  className="px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong text-on-surface font-mono text-xs focus:border-primary-hover focus:ring-2 focus:ring-primary/30 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={reportData.rows.length === 0}
                  onClick={handleCopyReportSummary}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-on-surface text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {reportCopied ? (
                    <>
                      <Check className="w-4 h-4 text-success" aria-hidden="true" />
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" aria-hidden="true" />
                      <span>Copy Summary</span>
                    </>
                  )}
                </button>

                <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-primary-tint border border-primary/50 text-on-surface">
                  <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider">
                    Total:
                  </span>
                  <span className="font-mono text-xs font-bold text-on-surface tabular-nums">
                    {formatDurationHM(reportData.totalSeconds)}
                  </span>
                </div>
              </div>
            </div>

            {reportError && (
              <div className="rounded-xl bg-error-tint border border-error/20 px-4 py-3 text-sm text-error">
                {reportError}
              </div>
            )}

            {/* Summary Table (Grouped by Day -> Task) */}
            {reportLoading && reportData.rows.length === 0 ? (
              <TableSkeleton rows={4} label="Loading time report…" />
            ) : reportData.rows.length === 0 ? (
              <div className="py-12 px-6 border border-outline rounded-xl bg-surface text-center flex flex-col items-center gap-2">
                <Clock className="w-7 h-7 text-muted" aria-hidden="true" />
                <h3 className="font-headline text-base font-semibold text-on-surface">
                  No time logged for this period
                </h3>
                <p className="text-[13px] text-muted max-w-md">
                  Start a timer on an active task or add manual time in Task Details to see entries
                  here.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border border-outline rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-surface-container-low border-b border-outline">
                      <th className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                        Date
                      </th>
                      <th className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-on-surface">
                        Task
                      </th>
                      <th className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                        Project
                      </th>
                      <th className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap">
                        Sessions
                      </th>
                      <th className="py-2.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-on-surface whitespace-nowrap text-right">
                        Time Logged
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline bg-surface-container">
                    {reportData.rows.map((entry) => {
                      const isExpanded = Boolean(expandedReportKeys[entry.key]);
                      return (
                        <Fragment key={entry.key}>
                          <tr className="hover:bg-surface/70 transition-colors">
                            <td className="py-3 px-4 font-mono text-xs text-on-surface-variant tabular-nums whitespace-nowrap align-middle">
                              {entry.dateLabel}
                            </td>
                            <td className="py-3 px-4 align-middle min-w-[240px]">
                              <p className="text-sm font-semibold text-on-surface break-words">
                                {entry.title}
                              </p>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap align-middle">
                              <span className="px-2 py-0.5 rounded bg-surface-variant text-on-surface-variant font-mono text-xs">
                                {entry.projectName}
                              </span>
                            </td>
                            <td className="py-3 px-4 whitespace-nowrap align-middle">
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() => handleToggleReportDetails(entry.key)}
                                title={isExpanded ? 'Hide session details' : 'Show session details'}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors border ${
                                  isExpanded
                                    ? 'bg-primary-tint border-primary/50 text-on-surface'
                                    : 'bg-surface-variant border-outline hover:bg-outline text-on-surface-variant'
                                }`}
                              >
                                <span className="tabular-nums">{entry.sessionSummary}</span>
                                {isExpanded ? (
                                  <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                )}
                              </button>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs font-bold text-on-surface tabular-nums text-right whitespace-nowrap align-middle">
                              {formatDurationHM(entry.totalSeconds)}
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-surface">
                              <td
                                colSpan={5}
                                className="px-6 py-3 bg-[#FAF9F0] border-l-2 border-primary"
                              >
                                <div className="flex flex-col">
                                  {entry.sessions.map((s) => {
                                    const isEditingThis =
                                      editingSessionId === s.id &&
                                      editingSessionSource === 'report';
                                    const sessionWithTask = { ...s, taskId: entry.taskId };

                                    if (isEditingThis) {
                                      return (
                                        <div
                                          key={s.id}
                                          className="py-2 border-b border-outline last:border-b-0"
                                        >
                                          {renderInlineSessionEditor(sessionWithTask, false)}
                                        </div>
                                      );
                                    }

                                    return (
                                      <div
                                        key={s.id}
                                        className="flex items-center justify-between gap-4 py-2 border-b border-outline last:border-b-0"
                                      >
                                        <div className="flex items-center gap-3 min-w-0 flex-1">
                                          <span className="font-mono text-xs text-muted tabular-nums min-w-[148px] shrink-0 whitespace-nowrap">
                                            {s.timeRange || formatSessionTimestamp(s.startedAt)}
                                          </span>
                                          <span
                                            className={`px-2 py-0.5 rounded text-[10px] font-semibold text-center min-w-[58px] shrink-0 ${
                                              s.entryType === 'timer'
                                                ? 'bg-primary-tint border border-primary/40 text-on-surface'
                                                : 'bg-surface-variant text-on-surface-variant border border-outline'
                                            }`}
                                          >
                                            {s.entryType === 'timer' ? 'Timer' : 'Manual'}
                                          </span>
                                          {s.isRunning && (
                                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-success/10 text-[10px] font-semibold text-success shrink-0">
                                              <span
                                                className="w-1.5 h-1.5 rounded-full bg-success animate-pulse"
                                                aria-hidden="true"
                                              />
                                              Live
                                            </span>
                                          )}
                                          {s.note && (
                                            <span
                                              className="text-xs text-on-surface-variant truncate"
                                              title={s.note}
                                            >
                                              {s.note}
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-3 shrink-0">
                                          <span className="font-mono text-xs font-bold text-on-surface tabular-nums min-w-[60px] text-right">
                                            {s.isRunning
                                              ? formatClockHMS(s.durationSeconds)
                                              : formatDurationHM(s.durationSeconds)}
                                          </span>
                                          <div className="inline-flex items-center gap-1">
                                            {s.isRunning ? (
                                              <span
                                                className="inline-flex items-center gap-1 text-[10px] text-muted"
                                                title="Stop the timer first to edit this entry"
                                              >
                                                <button
                                                  type="button"
                                                  disabled
                                                  aria-label="Stop timer first to edit"
                                                  className="p-1.5 rounded-lg text-muted/50 cursor-not-allowed"
                                                >
                                                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                                </button>
                                                <span className="hidden sm:inline pr-1">
                                                  Stop to edit
                                                </span>
                                              </span>
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  openEditSession(sessionWithTask, 'report')
                                                }
                                                title="Edit time entry"
                                                aria-label="Edit time entry"
                                                className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container border border-transparent hover:border-outline transition-colors cursor-pointer"
                                              >
                                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              disabled={deletingTimeLogId === s.id}
                                              onClick={() => handleDeleteTimeLog(sessionWithTask)}
                                              title="Remove time entry"
                                              aria-label="Remove time entry"
                                              className="p-1.5 rounded-lg text-on-surface-variant hover:text-error hover:bg-error-tint border border-transparent hover:border-error/20 transition-colors disabled:opacity-50 cursor-pointer"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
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
                        ? 'bg-primary text-on-primary ring-2 ring-primary/40 hover:bg-primary-hover'
                        : 'bg-primary hover:bg-primary-hover text-on-primary'
                    }`}
                  >
                    {activeTimer?.task_id === detailTask.id ? (
                      <>
                        <Pause className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>Pause Timer</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>
                          {!activeTimer && pausedTimer?.taskId === detailTask.id
                            ? 'Resume Timer'
                            : 'Start Timer'}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {/* Manual Time Entry (strictly validated) */}
                <div className="flex flex-wrap items-end gap-2">
                  <label className="w-20 flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-on-surface-variant">Hours</span>
                    <input
                      type="number"
                      min="0"
                      max="24"
                      step="1"
                      disabled={isSubmittingTime}
                      value={manualHours}
                      onChange={(e) => {
                        setManualHours(e.target.value);
                        if (timeEntryError) setTimeEntryError('');
                      }}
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
                      step="1"
                      disabled={isSubmittingTime}
                      value={manualMinutes}
                      onChange={(e) => {
                        setManualMinutes(e.target.value);
                        if (timeEntryError) setTimeEntryError('');
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none font-mono text-xs tabular-nums"
                    />
                  </label>
                  <label className="flex-1 min-w-[150px] flex flex-col gap-1">
                    <span className="text-[11px] font-semibold text-on-surface-variant flex items-center justify-between gap-2">
                      <span>Note (optional)</span>
                      <span className="font-mono text-[10px] text-muted tabular-nums">
                        {manualNote.length}/{MAX_NOTE_LENGTH}
                      </span>
                    </span>
                    <input
                      type="text"
                      maxLength={MAX_NOTE_LENGTH}
                      disabled={isSubmittingTime}
                      value={manualNote}
                      onChange={(e) => {
                        setManualNote(e.target.value);
                        if (timeEntryError) setTimeEntryError('');
                      }}
                      placeholder="e.g. Verified staging build"
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-container text-on-surface border border-outline-strong focus:border-primary-hover focus:outline-none text-xs"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={isSubmittingTime}
                    onClick={handleAddManualTime}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-strong hover:bg-surface-variant text-on-surface text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{isSubmittingTime ? 'Adding…' : 'Add Time'}</span>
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
                        const isEditingThis =
                          editingSessionId === entry.id && editingSessionSource === 'modal';

                        if (isEditingThis) {
                          return (
                            <div key={entry.id} className="p-2">
                              {renderInlineSessionEditor(entry, true)}
                            </div>
                          );
                        }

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

                            <div className="flex items-center gap-1.5 shrink-0">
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
                              {isEntryRunning ? (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] text-muted"
                                  title="Stop the timer first to edit this entry"
                                >
                                  <button
                                    type="button"
                                    disabled
                                    aria-label="Stop timer first to edit"
                                    className="p-1 rounded text-muted/50 cursor-not-allowed"
                                  >
                                    <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                  <span className="hidden sm:inline">Stop to edit</span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => openEditSession(entry, 'modal')}
                                  title="Edit time entry"
                                  aria-label="Edit time entry"
                                  className="p-1 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-variant cursor-pointer"
                                >
                                  <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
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
