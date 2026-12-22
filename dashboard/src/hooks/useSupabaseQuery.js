import { useCallback, useEffect, useRef, useState } from 'react';

const inflightRequests = new Map();

const KNOWN_ERROR_MAPPINGS = [
  [/Invalid login credentials/i, 'Incorrect email or password.'],
  [/Email not confirmed/i, 'Please confirm your email address before signing in.'],
  [/New password should be different/i, 'Please choose a different password from your current one.'],
  [/Password should be at least/i, 'Password must be at least 12 characters.'],
  [
    /Target bug does not exist|This bug could not be found\. It may have been removed\./i,
    'This bug could not be found. It may have been removed.',
  ],
  [
    /Authentication required|Please sign in again to continue\./i,
    'Please sign in again to continue.',
  ],
  [
    /This RPC is restricted to developer role|Only developers can make this change\./i,
    'Only developers can make this change.',
  ],
  [
    /Developers may only transition bugs to In Progress or Ready for Retest|As a developer, you can only change a bug's status/i,
    'As a developer, you can only change a bug\'s status to "In Progress" or "Ready for Retest."',
  ],
  [
    /Bug not found or access denied|This bug wasn't found, or you don't have permission to edit it\./i,
    "This bug wasn't found, or you don't have permission to edit it.",
  ],
  [
    /Closed bugs cannot be modified by developers|This bug is already closed and can't be edited\./i,
    "This bug is already closed and can't be edited.",
  ],
  [
    /Only QC staff can review task drafts\./i,
    'Only QC staff can review task drafts.',
  ],
  [
    /This draft could not be found\. It may have been removed\./i,
    'This draft could not be found. It may have been removed.',
  ],
  [
    /You don't have permission to review this draft\./i,
    "You don't have permission to review this draft.",
  ],
  [
    /This draft has already been reviewed\./i,
    'This draft has already been reviewed.',
  ],
  [
    /Please enter a task title before adding it to your task list\./i,
    'Please enter a task title before adding it to your task list.',
  ],
  [
    /Only QC staff can update tasks\./i,
    'Only QC staff can update tasks.',
  ],
  [
    /This task could not be found\. It may have been removed\./i,
    'This task could not be found. It may have been removed.',
  ],
  [
    /You don't have permission to update this task\./i,
    "You don't have permission to update this task.",
  ],
  [/row-level security policy/i, "You don't have permission to perform this action."],
  [
    /Failed to fetch|NetworkError|Load failed/i,
    "Couldn't reach the server. Please check your connection and try again.",
  ],
];

/**
 * Logs the raw technical error to console.error for debugging and returns a
 * plain-English, user-friendly message for display in the UI.
 */
export function getFriendlyErrorMessage(
  err,
  fallback = 'Something went wrong. Please try again.'
) {
  if (err && import.meta.env.DEV) {
    console.error('[QC Hub Error]', err);
  }
  const rawMessage =
    typeof err === 'string'
      ? err
      : err?.message || err?.error_description || '';

  if (rawMessage) {
    for (const [pattern, friendly] of KNOWN_ERROR_MAPPINGS) {
      if (pattern.test(rawMessage)) {
        return friendly;
      }
    }
  }
  return fallback;
}

/**
 * Deduplicated async query hook with AbortController cancellation.
 * Prevents duplicate concurrent requests for the same cacheKey.
 */
export function useDedupedQuery(cacheKey, fetcher, deps = [], enabled = true) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(Boolean(enabled));
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  const run = useCallback(
    async (force = false) => {
      if (!enabled) {
        setLoading(false);
        return;
      }
      const controller = new AbortController();
      setLoading(true);
      setError(null);

      try {
        let promise = !force ? inflightRequests.get(cacheKey) : null;
        if (!promise) {
          promise = Promise.resolve(fetcher(controller.signal)).finally(() => {
            inflightRequests.delete(cacheKey);
          });
          inflightRequests.set(cacheKey, promise);
        }
        const result = await promise;
        if (mountedRef.current && !controller.signal.aborted) {
          setData(result);
        }
      } catch (err) {
        if (mountedRef.current && !controller.signal.aborted) {
          setError(
            getFriendlyErrorMessage(
              err,
              "We couldn't load this page right now. Please refresh and try again."
            )
          );
        }
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }

      return () => controller.abort();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheKey, enabled, ...deps]
  );

  useEffect(() => {
    mountedRef.current = true;
    const cleanupPromise = run(false);

    // Automatically refresh project lists across pages when an admin adds or edits a project
    const isProjectsQuery = typeof cacheKey === 'string' && cacheKey.includes('projects');
    const handleProjectsUpdated = () => {
      if (mountedRef.current) run(true);
    };
    if (isProjectsQuery) {
      window.addEventListener('qc-hub:projects-updated', handleProjectsUpdated);
    }

    return () => {
      mountedRef.current = false;
      if (isProjectsQuery) {
        window.removeEventListener('qc-hub:projects-updated', handleProjectsUpdated);
      }
      if (cleanupPromise && typeof cleanupPromise.then === 'function') {
        cleanupPromise.then((abort) => {
          if (typeof abort === 'function') abort();
        });
      }
    };
  }, [run, cacheKey]);

  return { data, setData, loading, error, refetch: () => run(true) };
}
