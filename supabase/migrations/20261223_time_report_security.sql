-- ============================================================================
-- Migration: 20261223_time_report_security.sql
-- Purpose:   Harden public.qc_task_time_logs & public.qc_tasks for time
--            tracking, pause/resume sessions, and Time Report payroll exports.
--            100% Idempotent | Supabase PostgreSQL 15+
-- ============================================================================

-- 1. Ensure required columns exist (safe if table already exists)
ALTER TABLE public.qc_tasks
  ADD COLUMN IF NOT EXISTS total_time_seconds integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.qc_task_time_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES public.qc_tasks(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  duration_seconds integer NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0 AND duration_seconds <= 86400),
  entry_type text NOT NULL DEFAULT 'timer' CHECK (entry_type IN ('timer', 'manual')),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qc_task_time_logs_time_range_check CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- 2. Defensively sanitize any legacy rows before enforcing strict CHECK / UNIQUE rules
UPDATE public.qc_task_time_logs
SET duration_seconds = 0
WHERE ended_at IS NULL AND duration_seconds IS DISTINCT FROM 0;

UPDATE public.qc_task_time_logs
SET duration_seconds = LEAST(GREATEST(COALESCE(duration_seconds, 0), 0), 86400)
WHERE duration_seconds IS NULL OR duration_seconds < 0 OR duration_seconds > 86400;

UPDATE public.qc_task_time_logs
SET entry_type = 'timer'
WHERE entry_type IS NULL OR entry_type NOT IN ('timer', 'manual');

UPDATE public.qc_task_time_logs
SET note = left(COALESCE(note, ''), 500)
WHERE note IS NULL OR char_length(note) > 500;

UPDATE public.qc_task_time_logs
SET ended_at = started_at
WHERE ended_at IS NOT NULL AND ended_at < started_at;

-- If any user historically had multiple running timers, keep only the newest active one
WITH ranked_active AS (
  SELECT
    id,
    started_at,
    ROW_NUMBER() OVER (
      PARTITION BY owner_user_id
      ORDER BY started_at DESC, created_at DESC, id DESC
    ) AS rn
  FROM public.qc_task_time_logs
  WHERE ended_at IS NULL
)
UPDATE public.qc_task_time_logs l
SET
  ended_at = GREATEST(l.started_at, now()),
  duration_seconds = LEAST(
    86400,
    GREATEST(0, floor(EXTRACT(EPOCH FROM (GREATEST(l.started_at, now()) - l.started_at)))::integer)
  )
FROM ranked_active ra
WHERE l.id = ra.id
  AND ra.rn > 1;

-- 3. Enforce NOT NULL defaults & strict CHECK constraints on public.qc_task_time_logs
ALTER TABLE public.qc_task_time_logs
  ALTER COLUMN duration_seconds SET DEFAULT 0,
  ALTER COLUMN duration_seconds SET NOT NULL,
  ALTER COLUMN entry_type SET DEFAULT 'timer',
  ALTER COLUMN entry_type SET NOT NULL,
  ALTER COLUMN note SET DEFAULT '',
  ALTER COLUMN note SET NOT NULL;

ALTER TABLE public.qc_task_time_logs
  DROP CONSTRAINT IF EXISTS qc_task_time_logs_duration_seconds_check,
  ADD CONSTRAINT qc_task_time_logs_duration_seconds_check
    CHECK (duration_seconds >= 0 AND duration_seconds <= 86400);

ALTER TABLE public.qc_task_time_logs
  DROP CONSTRAINT IF EXISTS qc_task_time_logs_entry_type_check,
  ADD CONSTRAINT qc_task_time_logs_entry_type_check
    CHECK (entry_type IN ('timer', 'manual'));

ALTER TABLE public.qc_task_time_logs
  DROP CONSTRAINT IF EXISTS qc_task_time_logs_note_len_check,
  ADD CONSTRAINT qc_task_time_logs_note_len_check
    CHECK (char_length(note) <= 500);

ALTER TABLE public.qc_task_time_logs
  DROP CONSTRAINT IF EXISTS qc_task_time_logs_time_range_check,
  ADD CONSTRAINT qc_task_time_logs_time_range_check
    CHECK (ended_at IS NULL OR ended_at >= started_at);

ALTER TABLE public.qc_tasks
  DROP CONSTRAINT IF EXISTS qc_tasks_total_time_seconds_check,
  ADD CONSTRAINT qc_tasks_total_time_seconds_check
    CHECK (total_time_seconds >= 0);

-- 4. Single Active Timer Guarantee (partial unique index) + Time Report index
DROP INDEX IF EXISTS public.idx_qc_task_time_logs_owner_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_qc_task_time_logs_owner_active_timer
  ON public.qc_task_time_logs (owner_user_id)
  WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_task_created
  ON public.qc_task_time_logs (task_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_owner_started
  ON public.qc_task_time_logs (owner_user_id, started_at DESC);

-- 5. Safe SECURITY INVOKER server-side recalculation functions & triggers
--    search_path = public, internal prevents search-path hijacking.
CREATE OR REPLACE FUNCTION internal.recalculate_task_total_time(p_task_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, internal
AS $$
DECLARE
  v_total integer := 0;
BEGIN
  IF p_task_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(SUM(l.duration_seconds), 0)::integer
  INTO v_total
  FROM public.qc_task_time_logs l
  WHERE l.task_id = p_task_id
    AND l.ended_at IS NOT NULL;

  UPDATE public.qc_tasks
  SET total_time_seconds = v_total
  WHERE id = p_task_id;

  RETURN v_total;
END;
$$;

CREATE OR REPLACE FUNCTION internal.qc_task_time_logs_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, internal
AS $$
BEGIN
  NEW.note := COALESCE(NEW.note, '');
  IF NEW.ended_at IS NULL THEN
    NEW.duration_seconds := 0;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION internal.qc_task_time_logs_after_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, internal
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM internal.recalculate_task_total_time(OLD.task_id);
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.task_id IS DISTINCT FROM NEW.task_id THEN
    PERFORM internal.recalculate_task_total_time(OLD.task_id);
  END IF;

  PERFORM internal.recalculate_task_total_time(NEW.task_id);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION internal.qc_tasks_lifecycle_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, internal
AS $$
BEGIN
  NEW.updated_at := now();

  IF TG_OP = 'INSERT' THEN
    NEW.total_time_seconds := 0;
    IF NEW.status = 'Done' AND NEW.completed_at IS NULL THEN
      NEW.completed_at := now();
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Never trust a client-supplied total_time_seconds; always derive from time logs
    SELECT COALESCE(SUM(l.duration_seconds), 0)::integer
    INTO NEW.total_time_seconds
    FROM public.qc_task_time_logs l
    WHERE l.task_id = NEW.id
      AND l.ended_at IS NOT NULL;

    IF NEW.status = 'Done' AND OLD.status IS DISTINCT FROM 'Done' THEN
      NEW.completed_at := COALESCE(NEW.completed_at, now());
    ELSIF NEW.status <> 'Done' AND OLD.status = 'Done' THEN
      NEW.completed_at := NULL;
    END IF;

    -- Preserve logged Daily Work Log link if a completed task is later reopened
    IF OLD.logged_to_daily_log_id IS NOT NULL THEN
      NEW.logged_to_daily_log_id := OLD.logged_to_daily_log_id;
    END IF;
    IF OLD.logged_to_daily_log_date IS NOT NULL THEN
      NEW.logged_to_daily_log_date := OLD.logged_to_daily_log_date;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION internal.recalculate_task_total_time(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION internal.recalculate_task_total_time(uuid) TO authenticated;

DROP TRIGGER IF EXISTS trg_qc_task_time_logs_before_write ON public.qc_task_time_logs;
CREATE TRIGGER trg_qc_task_time_logs_before_write
  BEFORE INSERT OR UPDATE ON public.qc_task_time_logs
  FOR EACH ROW
  EXECUTE FUNCTION internal.qc_task_time_logs_before_write();

DROP TRIGGER IF EXISTS trg_qc_task_time_logs_after_change ON public.qc_task_time_logs;
CREATE TRIGGER trg_qc_task_time_logs_after_change
  AFTER INSERT OR UPDATE OR DELETE ON public.qc_task_time_logs
  FOR EACH ROW
  EXECUTE FUNCTION internal.qc_task_time_logs_after_change();

DROP TRIGGER IF EXISTS trg_qc_tasks_lifecycle ON public.qc_tasks;
CREATE TRIGGER trg_qc_tasks_lifecycle
  BEFORE INSERT OR UPDATE ON public.qc_tasks
  FOR EACH ROW
  EXECUTE FUNCTION internal.qc_tasks_lifecycle_trigger();

-- 6. Strict Row Level Security (RLS) on public.qc_task_time_logs
ALTER TABLE public.qc_task_time_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.qc_task_time_logs FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.qc_task_time_logs TO authenticated;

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
    (
      internal.is_admin()
      OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
    )
    AND EXISTS (
      SELECT 1
      FROM public.qc_tasks t
      WHERE t.id = task_id
        AND (t.owner_user_id = (SELECT auth.uid()) OR internal.is_admin())
        AND t.owner_user_id = owner_user_id
    )
  );

DROP POLICY IF EXISTS "qc_task_time_logs_owner_update" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_update" ON public.qc_task_time_logs
  FOR UPDATE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    (
      internal.is_admin()
      OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
    )
    AND EXISTS (
      SELECT 1
      FROM public.qc_tasks t
      WHERE t.id = task_id
        AND (t.owner_user_id = (SELECT auth.uid()) OR internal.is_admin())
        AND t.owner_user_id = owner_user_id
    )
  );

DROP POLICY IF EXISTS "qc_task_time_logs_owner_delete" ON public.qc_task_time_logs;
CREATE POLICY "qc_task_time_logs_owner_delete" ON public.qc_task_time_logs
  FOR DELETE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

-- 7. One-time backfill: sync qc_tasks.total_time_seconds strictly from time logs
UPDATE public.qc_tasks t
SET total_time_seconds = COALESCE(sub.total_secs, 0)
FROM (
  SELECT task_id, SUM(duration_seconds)::integer AS total_secs
  FROM public.qc_task_time_logs
  WHERE ended_at IS NOT NULL
  GROUP BY task_id
) sub
WHERE t.id = sub.task_id
  AND t.total_time_seconds IS DISTINCT FROM COALESCE(sub.total_secs, 0);

UPDATE public.qc_tasks t
SET total_time_seconds = 0
WHERE t.total_time_seconds IS DISTINCT FROM 0
  AND NOT EXISTS (
    SELECT 1
    FROM public.qc_task_time_logs l
    WHERE l.task_id = t.id
      AND l.ended_at IS NOT NULL
  );
