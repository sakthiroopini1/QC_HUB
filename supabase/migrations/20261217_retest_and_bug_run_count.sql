-- Track re-tested & passed tests per run and failure recurrence count per bug
ALTER TABLE public.test_runs
  ADD COLUMN IF NOT EXISTS retested_passed_count integer NOT NULL DEFAULT 0;

ALTER TABLE public.bugs
  ADD COLUMN IF NOT EXISTS run_count integer NOT NULL DEFAULT 1;

NOTIFY pgrst, 'reload schema';
