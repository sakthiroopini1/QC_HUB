-- ============================================================================
-- Migration: Lightweight ClickUp-style Time Tracking for QC Tasks
--   - Adds total_time_seconds to public.qc_tasks
--   - Creates public.qc_task_time_logs with indexes and owner-scoped RLS
-- 100% Idempotent | Safe to run multiple times in Supabase SQL Editor.
-- ============================================================================

-- 1. Add total_time_seconds column to public.qc_tasks
ALTER TABLE public.qc_tasks
  ADD COLUMN IF NOT EXISTS total_time_seconds integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'qc_tasks_total_time_seconds_check'
      AND conrelid = 'public.qc_tasks'::regclass
  ) THEN
    ALTER TABLE public.qc_tasks
      ADD CONSTRAINT qc_tasks_total_time_seconds_check
      CHECK (total_time_seconds >= 0);
  END IF;
END $$;

-- 2. Create public.qc_task_time_logs table
CREATE TABLE IF NOT EXISTS public.qc_task_time_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.qc_tasks(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0),
  entry_type text NOT NULL DEFAULT 'timer' CHECK (entry_type IN ('timer', 'manual')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Indexes for session history & fast active-timer lookup
CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_task_created
  ON public.qc_task_time_logs (task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_owner_active
  ON public.qc_task_time_logs (owner_user_id)
  WHERE ended_at IS NULL;

-- 4. Permissions & Row Level Security (strictly owner-scoped, matching qc_tasks)
REVOKE ALL ON TABLE public.qc_task_time_logs FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.qc_task_time_logs TO authenticated;

ALTER TABLE public.qc_task_time_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "qc_task_time_logs_owner_select" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_select" ON public.qc_task_time_logs
  FOR SELECT TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_task_time_logs_owner_insert" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_insert" ON public.qc_task_time_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_task_time_logs_owner_update" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_update" ON public.qc_task_time_logs
  FOR UPDATE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_task_time_logs_owner_delete" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_delete" ON public.qc_task_time_logs
  FOR DELETE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );
