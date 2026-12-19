'use strict';

const VALID_STATUSES = new Set(['passed', 'failed', 'skipped', 'blocked']);

/**
 * Normalizes a Playwright or manual test status into the canonical schema status.
 * @param {string | null | undefined} rawStatus
 * @returns {'passed' | 'failed' | 'skipped' | 'blocked' | null}
 */
function normalizeStatus(rawStatus) {
  if (!rawStatus || typeof rawStatus !== 'string') return null;
  const s = rawStatus.trim().toLowerCase();
  if (s === 'passed' || s === 'expected' || s === 'ok') return 'passed';
  if (s === 'failed' || s === 'unexpected' || s === 'timedout' || s === 'interrupted') return 'failed';
  if (s === 'skipped' || s === 'fixme') return 'skipped';
  if (s === 'blocked') return 'blocked';
  return VALID_STATUSES.has(s) ? s : null;
}

/**
 * Classifies a test execution result for failure type, regression, and flakiness.
 *
 * Rules:
 * - If currentStatus !== 'failed':
 *     failureClassification = null, isRegression = false
 * - If currentStatus === 'failed' and (previousStatus === 'passed' || previousStatus == null):
 *     failureClassification = 'New Bug', isRegression = (previousStatus === 'passed')
 * - If currentStatus === 'failed' and previousStatus === 'failed':
 *     failureClassification = 'Existing Known Issue', isRegression = false
 * - If currentStatus === 'failed' and previousStatus is 'skipped' or 'blocked':
 *     Looks back to the most recent non-skipped/non-blocked status in recentStatuses;
 *     if that was 'failed' -> 'Existing Known Issue', else -> 'New Bug' (isRegression if prior was 'passed').
 * - isFlaky = true if the last 5 pass/fail statuses (including currentStatus) contain
 *     >= 2 pass<->fail transitions.
 *
 * @param {{
 *   currentStatus: string,
 *   previousStatus?: string | null,
 *   recentStatuses?: Array<string | null | undefined>
 * }} input
 * @returns {{
 *   status: 'passed' | 'failed' | 'skipped' | 'blocked',
 *   failureClassification: 'New Bug' | 'Existing Known Issue' | null,
 *   isRegression: boolean,
 *   isFlaky: boolean,
 *   transitions: number
 * }}
 */
function classifyFailure({ currentStatus, previousStatus = null, recentStatuses = [] } = {}) {
  const curr = normalizeStatus(currentStatus);
  if (!curr) {
    throw new Error(`Invalid currentStatus: ${String(currentStatus)}`);
  }

  const normalizedRecent = Array.isArray(recentStatuses)
    ? recentStatuses.map(normalizeStatus).filter(Boolean)
    : [];

  let prev = normalizeStatus(previousStatus);
  if (prev === null && normalizedRecent.length > 0) {
    prev = normalizedRecent[normalizedRecent.length - 1];
  }

  let failureClassification = null;
  let isRegression = false;

  if (curr === 'failed') {
    let effectivePrev = prev;
    if (effectivePrev === 'skipped' || effectivePrev === 'blocked') {
      const priorDecisive = [...normalizedRecent]
        .reverse()
        .find((s) => s === 'passed' || s === 'failed');
      effectivePrev = priorDecisive ?? null;
    }

    if (effectivePrev === 'failed') {
      failureClassification = 'Existing Known Issue';
      isRegression = false;
    } else {
      failureClassification = 'New Bug';
      isRegression = effectivePrev === 'passed';
    }
  }

  // Evaluate pass <-> fail transitions over the trailing window of 5 runs including currentStatus
  const combined = [...normalizedRecent, curr].slice(-5);
  const passFailSeq = combined.filter((s) => s === 'passed' || s === 'failed');

  let transitions = 0;
  for (let i = 1; i < passFailSeq.length; i += 1) {
    if (passFailSeq[i] !== passFailSeq[i - 1]) {
      transitions += 1;
    }
  }

  return {
    status: curr,
    failureClassification,
    isRegression,
    isFlaky: transitions >= 2,
    transitions,
  };
}

module.exports = {
  classifyFailure,
  normalizeStatus,
};
