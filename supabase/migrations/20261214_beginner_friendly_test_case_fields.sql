-- ============================================================================
-- Migration: Beginner-Friendly Test Case & Bug Reporting Fields
-- Date: 2026-12-14
-- Purpose:
--   Adds the full 10 beginner-friendly QC fields across test_cases,
--   test_results, and bugs:
--     TC ID, Project (project_id FK), Module (module_id FK), Scenario,
--     Type of Test (test_type), Priority, Preconditions, Test Steps,
--     Expected Result, and plain-English Actual Result (actual_result).
--   100% idempotent — safe to re-run in Supabase SQL Editor.
-- ============================================================================

-- 1. public.test_cases
ALTER TABLE public.test_cases
  ADD COLUMN IF NOT EXISTS scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_type text NOT NULL DEFAULT 'Functional',
  ADD COLUMN IF NOT EXISTS preconditions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_steps text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expected_result text NOT NULL DEFAULT '';

-- 2. public.test_results
ALTER TABLE public.test_results
  ADD COLUMN IF NOT EXISTS scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_type text NOT NULL DEFAULT 'Functional',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'Medium',
  ADD COLUMN IF NOT EXISTS preconditions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_steps text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS actual_result text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'test_results_priority_check'
      AND conrelid = 'public.test_results'::regclass
  ) THEN
    ALTER TABLE public.test_results
      ADD CONSTRAINT test_results_priority_check
      CHECK (priority IN ('Critical', 'High', 'Medium', 'Low'));
  END IF;
END $$;

-- 3. public.bugs
ALTER TABLE public.bugs
  ADD COLUMN IF NOT EXISTS tc_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_type text NOT NULL DEFAULT 'Functional',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'Medium',
  ADD COLUMN IF NOT EXISTS scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS preconditions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_steps text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expected_result text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS actual_result text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'bugs_priority_check'
      AND conrelid = 'public.bugs'::regclass
  ) THEN
    ALTER TABLE public.bugs
      ADD CONSTRAINT bugs_priority_check
      CHECK (priority IN ('Critical', 'High', 'Medium', 'Low'));
  END IF;
END $$;

-- 4. Targeted indexes for fast TC ID & Priority filtering
CREATE INDEX IF NOT EXISTS idx_bugs_proj_tc_id
  ON public.bugs (project_id, tc_id) WHERE tc_id <> '';

CREATE INDEX IF NOT EXISTS idx_test_results_run_priority
  ON public.test_results (run_id, priority);

-- 5. Safe non-destructive backfill for existing rows
UPDATE public.bugs
SET
  priority = CASE WHEN severity IN ('Critical', 'High', 'Medium', 'Low') THEN severity ELSE 'Medium' END,
  scenario = CASE WHEN scenario = '' THEN title ELSE scenario END,
  test_type = CASE WHEN test_type = 'Functional' AND category <> '' THEN category ELSE test_type END
WHERE scenario = '' OR priority IS NULL;

UPDATE public.test_cases
SET
  scenario = CASE WHEN scenario = '' THEN title ELSE scenario END,
  test_type = CASE WHEN test_type = 'Functional' AND category <> '' THEN category ELSE test_type END
WHERE scenario = '';

-- 6. Reload PostgREST schema cache so the Data API immediately sees the new columns
NOTIFY pgrst, 'reload schema';
