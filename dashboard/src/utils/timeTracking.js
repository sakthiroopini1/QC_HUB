export const LOCAL_TIMEZONE = 'Asia/Kolkata';
export const LOCAL_TZ_OFFSET = '+05:30';
export const MAX_DURATION_SECONDS = 86400; // 24 hours
export const MAX_NOTE_LENGTH = 500;

const DATE_KEY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: LOCAL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const REPORT_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: LOCAL_TIMEZONE,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
});

const TIME_OF_DAY_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: LOCAL_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const SESSION_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  timeZone: LOCAL_TIMEZONE,
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

export function getLocalDateKey(dateOrIso = new Date()) {
  const date = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = DATE_KEY_FORMATTER.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) return '';
  return `${year}-${month}-${day}`;
}

export function isValidDateKey(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function shiftDateKey(dateKey, deltaDays) {
  if (!isValidDateKey(dateKey)) return getLocalDateKey();
  const [year, month, day] = dateKey.split('-').map(Number);
  const utcDate = new Date(Date.UTC(year, month - 1, day + deltaDays));
  const y = utcDate.getUTCFullYear();
  const m = String(utcDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utcDate.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getYesterdayDateKey() {
  return shiftDateKey(getLocalDateKey(), -1);
}

export function getWeekRangeDateKeys(anchorDateKey = getLocalDateKey()) {
  const baseKey = isValidDateKey(anchorDateKey) ? anchorDateKey : getLocalDateKey();
  const [year, month, day] = baseKey.split('-').map(Number);
  const utcDay = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (utcDay + 6) % 7;
  const startDateKey = shiftDateKey(baseKey, -daysSinceMonday);
  const endDateKey = shiftDateKey(startDateKey, 6);
  return { startDateKey, endDateKey };
}

export function getLocalDayBoundsIso(startDateKey, endDateKey = startDateKey) {
  const safeStart = isValidDateKey(startDateKey) ? startDateKey : getLocalDateKey();
  const safeEnd = isValidDateKey(endDateKey) ? endDateKey : safeStart;
  const start = new Date(`${safeStart}T00:00:00.000${LOCAL_TZ_OFFSET}`);
  const end = new Date(`${safeEnd}T23:59:59.999${LOCAL_TZ_OFFSET}`);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

export function getReportDateRange(rangeType, customDateKey) {
  const todayKey = getLocalDateKey();
  if (rangeType === 'yesterday') {
    const yKey = getYesterdayDateKey();
    return {
      startDateKey: yKey,
      endDateKey: yKey,
      ...getLocalDayBoundsIso(yKey, yKey),
    };
  }
  if (rangeType === 'week') {
    const { startDateKey, endDateKey } = getWeekRangeDateKeys(todayKey);
    return {
      startDateKey,
      endDateKey,
      ...getLocalDayBoundsIso(startDateKey, endDateKey),
    };
  }
  if (rangeType === 'custom' && isValidDateKey(customDateKey)) {
    return {
      startDateKey: customDateKey,
      endDateKey: customDateKey,
      ...getLocalDayBoundsIso(customDateKey, customDateKey),
    };
  }
  return {
    startDateKey: todayKey,
    endDateKey: todayKey,
    ...getLocalDayBoundsIso(todayKey, todayKey),
  };
}

export function formatReportDate(dateKey) {
  if (!isValidDateKey(dateKey)) return '';
  const date = new Date(`${dateKey}T12:00:00.000${LOCAL_TZ_OFFSET}`);
  if (Number.isNaN(date.getTime())) return dateKey;
  return REPORT_DATE_FORMATTER.format(date);
}

export function formatTimeOfDay(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return TIME_OF_DAY_FORMATTER.format(date).toUpperCase();
}

export function formatSessionTimestamp(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return SESSION_TIMESTAMP_FORMATTER.format(date);
}

export function formatSessionTimeRange(startedAt, endedAt, entryType) {
  const startLabel = formatTimeOfDay(startedAt);
  if (!startLabel) return '';
  if (endedAt === null || endedAt === undefined) {
    return `${startLabel} – Now`;
  }
  const endLabel = formatTimeOfDay(endedAt);
  if (!endLabel || (entryType === 'manual' && startLabel === endLabel)) {
    return startLabel;
  }
  return `${startLabel} – ${endLabel}`;
}

export function formatDurationHM(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function formatClockHMS(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

export function validateManualTimeEntry(hoursRaw, minutesRaw, noteRaw) {
  const hStr = String(hoursRaw ?? '').trim();
  const mStr = String(minutesRaw ?? '').trim();

  if (hStr !== '' && !/^\d+$/.test(hStr)) {
    return { valid: false, error: 'Hours must be a whole number between 0 and 24.' };
  }
  if (mStr !== '' && !/^\d+$/.test(mStr)) {
    return { valid: false, error: 'Minutes must be a whole number between 0 and 59.' };
  }

  const hours = hStr === '' ? 0 : Number.parseInt(hStr, 10);
  const minutes = mStr === '' ? 0 : Number.parseInt(mStr, 10);

  if (!Number.isInteger(hours) || hours < 0 || hours > 24) {
    return { valid: false, error: 'Hours must be between 0 and 24.' };
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return { valid: false, error: 'Minutes must be between 0 and 59.' };
  }

  const durationSeconds = hours * 3600 + minutes * 60;
  if (durationSeconds <= 0) {
    return { valid: false, error: 'Please enter at least 1 minute to log time.' };
  }
  if (durationSeconds > MAX_DURATION_SECONDS) {
    return { valid: false, error: 'A single time entry cannot exceed 24 hours (24h 00m).' };
  }

  const trimmedNote = String(noteRaw ?? '').trim();
  if (trimmedNote.length > MAX_NOTE_LENGTH) {
    return {
      valid: false,
      error: `Note cannot exceed ${MAX_NOTE_LENGTH} characters (currently ${trimmedNote.length}).`,
    };
  }

  return {
    valid: true,
    hours,
    minutes,
    durationSeconds,
    note: trimmedNote,
  };
}

export function groupTimeLogsForReport({
  logs = [],
  tasksById = new Map(),
  projectMap = new Map(),
  activeTimer = null,
  activeElapsedSeconds = 0,
  startDateKey = '',
  endDateKey = '',
}) {
  const todayKey = getLocalDateKey();
  const groups = new Map();

  function addEntry(entry) {
    const dayKey = getLocalDateKey(entry.started_at || entry.created_at) || todayKey;
    if (startDateKey && dayKey < startDateKey) return;
    if (endDateKey && dayKey > endDateKey) return;

    const taskRecord = entry.qc_tasks || tasksById.get(entry.task_id) || null;
    const taskId = entry.task_id;
    const key = `${dayKey}::${taskId}`;
    const seconds = Math.max(0, Math.floor(Number(entry.duration_seconds) || 0));
    const entryType = entry.entry_type === 'manual' ? 'manual' : 'timer';

    if (!groups.has(key)) {
      const projectId = taskRecord?.project_id || null;
      groups.set(key, {
        key,
        dayKey,
        dateLabel: formatReportDate(dayKey),
        taskId,
        title: taskRecord?.title || 'Untitled Task',
        projectName: (projectId && projectMap.get(projectId)) || 'General / Ops',
        totalSeconds: 0,
        timerCount: 0,
        manualCount: 0,
        sessions: [],
      });
    }

    const group = groups.get(key);
    group.totalSeconds += seconds;
    if (entryType === 'manual') {
      group.manualCount += 1;
    } else {
      group.timerCount += 1;
    }
    group.sessions.push({
      id: entry.id,
      startedAt: entry.started_at || entry.created_at,
      endedAt: entry.ended_at ?? null,
      timeRange: formatSessionTimeRange(
        entry.started_at || entry.created_at,
        entry.ended_at ?? null,
        entryType
      ),
      entryType,
      isRunning: entry.ended_at === null,
      note: entry.note || '',
      durationSeconds: seconds,
    });
  }

  for (const row of logs || []) {
    const isLive = activeTimer && row.id === activeTimer.id && row.ended_at === null;
    addEntry(
      isLive
        ? {
            ...row,
            duration_seconds: Math.max(0, Math.floor(activeElapsedSeconds)),
            note: row.note || 'Active timer session',
          }
        : row
    );
  }

  // If the running timer isn't yet present in fetched logs (e.g. just started), inject it if in range
  if (
    activeTimer?.id &&
    activeTimer.task_id &&
    !(logs || []).some((row) => row.id === activeTimer.id)
  ) {
    addEntry({
      ...activeTimer,
      ended_at: null,
      duration_seconds: Math.max(0, Math.floor(activeElapsedSeconds)),
      note: activeTimer.note || 'Active timer session',
    });
  }

  const rows = Array.from(groups.values())
    .map((group) => {
      const parts = [];
      if (group.timerCount > 0) parts.push(`${group.timerCount} timer`);
      if (group.manualCount > 0) parts.push(`${group.manualCount} manual`);
      const sortedSessions = group.sessions.sort((a, b) =>
        String(b.startedAt || '').localeCompare(String(a.startedAt || ''))
      );
      return {
        ...group,
        sessions: sortedSessions,
        sessionSummary: parts.join(' · '),
      };
    })
    .sort((a, b) => {
      if (a.dayKey !== b.dayKey) return b.dayKey.localeCompare(a.dayKey);
      return b.totalSeconds - a.totalSeconds;
    });

  const totalSeconds = rows.reduce((sum, r) => sum + r.totalSeconds, 0);
  return { rows, totalSeconds };
}

export function buildTimeReportSummaryText(entries, totalSeconds) {
  const lines = (entries || []).map(
    (entry) =>
      `${entry.dateLabel} | ${entry.projectName} | ${entry.title} — ${formatDurationHM(
        entry.totalSeconds
      )}`
  );
  lines.push(`Total: ${formatDurationHM(totalSeconds)}`);
  return lines.join('\n');
}

export async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea fallback
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
