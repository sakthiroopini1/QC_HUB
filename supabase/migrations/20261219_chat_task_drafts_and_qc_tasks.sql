-- ============================================================================
-- Google Workspace Chat Task Drafts & Active QC Tasks Migration
-- 100% Idempotent | Supabase PostgreSQL 15+ | Strict Owner-Scoped RLS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tables: task_drafts, qc_tasks, chat_sync_state
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.task_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  source text NOT NULL DEFAULT 'google_chat' CHECK (source IN ('google_chat', 'manual')),
  source_space_id text NOT NULL,
  source_space_name text NOT NULL DEFAULT '',
  source_message_id text NOT NULL,
  source_thread_id text NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  sender_name text NOT NULL DEFAULT '',
  sender_email text NOT NULL DEFAULT '',
  raw_message text NOT NULL,
  suggested_title text NOT NULL CHECK (char_length(trim(suggested_title)) > 0),
  classification_reason text NOT NULL DEFAULT '',
  source_sent_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'added', 'discarded')),
  promoted_task_id uuid,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_user_id, source_message_id)
);

CREATE TABLE IF NOT EXISTS public.qc_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  source_draft_id uuid REFERENCES public.task_drafts(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) > 0),
  notes text NOT NULL DEFAULT '',
  source_space_name text NOT NULL DEFAULT '',
  source_url text NOT NULL DEFAULT '',
  sender_name text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Critical', 'High', 'Medium', 'Low')),
  status text NOT NULL DEFAULT 'To Do' CHECK (status IN ('To Do', 'In Progress', 'Done')),
  due_date date,
  completed_at timestamptz,
  logged_to_daily_log_id uuid REFERENCES public.daily_work_logs(id) ON DELETE SET NULL,
  logged_to_daily_log_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'fk_task_drafts_promoted_task'
      AND conrelid = 'public.task_drafts'::regclass
  ) THEN
    ALTER TABLE public.task_drafts
      ADD CONSTRAINT fk_task_drafts_promoted_task
      FOREIGN KEY (promoted_task_id)
      REFERENCES public.qc_tasks(id)
      ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.chat_sync_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  source_space_id text NOT NULL,
  source_space_name text NOT NULL DEFAULT '',
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_user_id, source_space_id)
);

-- ----------------------------------------------------------------------------
-- 2. Performance & Foreign-Key Indexes
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_task_drafts_owner_pending
  ON public.task_drafts (owner_user_id, source_sent_at DESC)
  WHERE status = 'draft';

CREATE INDEX IF NOT EXISTS idx_task_drafts_owner_reviewed
  ON public.task_drafts (owner_user_id, reviewed_at DESC)
  WHERE status <> 'draft';

CREATE INDEX IF NOT EXISTS idx_task_drafts_project
  ON public.task_drafts (project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qc_tasks_owner_status
  ON public.qc_tasks (owner_user_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_qc_tasks_project
  ON public.qc_tasks (project_id)
  WHERE project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_chat_sync_state_owner
  ON public.chat_sync_state (owner_user_id, last_synced_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Lifecycle & Timestamp Triggers
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION internal.qc_tasks_lifecycle_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();

  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'Done' AND NEW.completed_at IS NULL THEN
      NEW.completed_at := now();
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'Done' AND OLD.status IS DISTINCT FROM 'Done' THEN
      NEW.completed_at := COALESCE(NEW.completed_at, now());
    ELSIF NEW.status <> 'Done' AND OLD.status = 'Done' THEN
      NEW.completed_at := NULL;
    END IF;

    -- Once logged into a daily work log, preserve the audit link even if reopened
    -- so we never silently delete/edit a published Daily Log entry or double-log it.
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

DROP TRIGGER IF EXISTS trg_task_drafts_updated_at ON public.task_drafts;
CREATE TRIGGER trg_task_drafts_updated_at
  BEFORE UPDATE ON public.task_drafts
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_qc_tasks_lifecycle ON public.qc_tasks;
CREATE TRIGGER trg_qc_tasks_lifecycle
  BEFORE INSERT OR UPDATE ON public.qc_tasks
  FOR EACH ROW EXECUTE FUNCTION internal.qc_tasks_lifecycle_trigger();

DROP TRIGGER IF EXISTS trg_chat_sync_state_updated_at ON public.chat_sync_state;
CREATE TRIGGER trg_chat_sync_state_updated_at
  BEFORE UPDATE ON public.chat_sync_state
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Atomic Promotion & Daily-Log Completion RPCs
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.promote_task_draft(
  p_draft_id uuid,
  p_title text DEFAULT NULL,
  p_project_id uuid DEFAULT NULL,
  p_priority text DEFAULT 'Medium',
  p_notes text DEFAULT NULL
)
RETURNS public.qc_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_draft public.task_drafts%ROWTYPE;
  v_task public.qc_tasks%ROWTYPE;
  v_title text;
  v_project_id uuid;
  v_priority text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Please sign in again to continue.' USING ERRCODE = '42501';
  END IF;

  v_role := internal.current_user_role();
  IF v_role NOT IN ('admin', 'qc_engineer') THEN
    RAISE EXCEPTION 'Only QC staff can review task drafts.' USING ERRCODE = '42501';
  END IF;

  SELECT d.* INTO v_draft
  FROM public.task_drafts d
  WHERE d.id = p_draft_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This draft could not be found. It may have been removed.' USING ERRCODE = '42501';
  END IF;

  IF v_role <> 'admin' AND v_draft.owner_user_id <> v_uid THEN
    RAISE EXCEPTION 'You don''t have permission to review this draft.' USING ERRCODE = '42501';
  END IF;

  IF v_draft.status <> 'draft' THEN
    RAISE EXCEPTION 'This draft has already been reviewed.' USING ERRCODE = '22023';
  END IF;

  v_title := trim(COALESCE(NULLIF(trim(COALESCE(p_title, '')), ''), v_draft.suggested_title));
  IF char_length(v_title) = 0 THEN
    RAISE EXCEPTION 'Please enter a task title before adding it to your task list.' USING ERRCODE = '22023';
  END IF;

  v_priority := COALESCE(NULLIF(trim(COALESCE(p_priority, '')), ''), 'Medium');
  IF v_priority NOT IN ('Critical', 'High', 'Medium', 'Low') THEN
    RAISE EXCEPTION 'Please choose a valid priority (Critical, High, Medium, or Low).' USING ERRCODE = '22023';
  END IF;

  v_project_id := COALESCE(p_project_id, v_draft.project_id);

  INSERT INTO public.qc_tasks (
    owner_user_id,
    project_id,
    source_draft_id,
    title,
    notes,
    source_space_name,
    source_url,
    sender_name,
    priority,
    status
  )
  VALUES (
    v_draft.owner_user_id,
    v_project_id,
    v_draft.id,
    v_title,
    trim(COALESCE(p_notes, '')),
    v_draft.source_space_name,
    v_draft.source_url,
    v_draft.sender_name,
    v_priority,
    'To Do'
  )
  RETURNING * INTO v_task;

  UPDATE public.task_drafts
  SET
    status = 'added',
    promoted_task_id = v_task.id,
    suggested_title = v_title,
    project_id = v_project_id,
    reviewed_at = now()
  WHERE id = v_draft.id;

  RETURN v_task;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_qc_task(
  p_task_id uuid,
  p_log_date date DEFAULT NULL
)
RETURNS public.qc_tasks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_task public.qc_tasks%ROWTYPE;
  v_log_date date;
  v_log_id uuid;
  v_existing_tasks jsonb;
  v_existing_touched uuid[];
  v_project_name text;
  v_new_entry jsonb;
  v_already_present boolean := false;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Please sign in again to continue.' USING ERRCODE = '42501';
  END IF;

  v_role := internal.current_user_role();
  IF v_role NOT IN ('admin', 'qc_engineer') THEN
    RAISE EXCEPTION 'Only QC staff can update tasks.' USING ERRCODE = '42501';
  END IF;

  SELECT t.* INTO v_task
  FROM public.qc_tasks t
  WHERE t.id = p_task_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This task could not be found. It may have been removed.' USING ERRCODE = '42501';
  END IF;

  IF v_role <> 'admin' AND v_task.owner_user_id <> v_uid THEN
    RAISE EXCEPTION 'You don''t have permission to update this task.' USING ERRCODE = '42501';
  END IF;

  -- If this task was already logged into a Daily Work Log previously (e.g., reopened and completed again),
  -- mark it Done without modifying or duplicating the existing Daily Work Log entry.
  IF v_task.logged_to_daily_log_id IS NOT NULL THEN
    UPDATE public.qc_tasks
    SET
      status = 'Done',
      completed_at = now()
    WHERE id = v_task.id
    RETURNING * INTO v_task;

    RETURN v_task;
  END IF;

  v_log_date := COALESCE(p_log_date, (now() AT TIME ZONE 'Asia/Kolkata')::date);

  IF v_task.project_id IS NOT NULL THEN
    SELECT p.name INTO v_project_name
    FROM public.projects p
    WHERE p.id = v_task.project_id;
  END IF;

  v_new_entry := jsonb_build_object(
    'task_id', v_task.id,
    'project_id', v_task.project_id,
    'project_name', COALESCE(v_project_name, ''),
    'description', v_task.title,
    'source_space', NULLIF(v_task.source_space_name, ''),
    'added_at', now()
  );

  SELECT d.id, COALESCE(d.off_chat_tasks, '[]'::jsonb), COALESCE(d.projects_touched, '{}'::uuid[])
  INTO v_log_id, v_existing_tasks, v_existing_touched
  FROM public.daily_work_logs d
  WHERE d.log_date = v_log_date
    AND d.logged_by = v_task.owner_user_id
  FOR UPDATE;

  IF v_log_id IS NULL THEN
    INSERT INTO public.daily_work_logs (
      log_date,
      logged_by,
      project_id,
      projects_touched,
      status,
      summary,
      off_chat_tasks
    )
    VALUES (
      v_log_date,
      v_task.owner_user_id,
      v_task.project_id,
      CASE WHEN v_task.project_id IS NOT NULL THEN ARRAY[v_task.project_id] ELSE '{}'::uuid[] END,
      'Published',
      'Daily QC work log',
      jsonb_build_array(v_new_entry)
    )
    RETURNING id INTO v_log_id;
  ELSE
    SELECT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(v_existing_tasks) elem
      WHERE elem->>'task_id' = v_task.id::text
    ) INTO v_already_present;

    IF NOT v_already_present THEN
      IF v_task.project_id IS NOT NULL AND NOT (v_task.project_id = ANY (v_existing_touched)) THEN
        v_existing_touched := array_append(v_existing_touched, v_task.project_id);
      END IF;

      UPDATE public.daily_work_logs
      SET
        off_chat_tasks = v_existing_tasks || jsonb_build_array(v_new_entry),
        projects_touched = v_existing_touched,
        project_id = COALESCE(project_id, v_task.project_id)
      WHERE id = v_log_id;
    END IF;
  END IF;

  UPDATE public.qc_tasks
  SET
    status = 'Done',
    completed_at = now(),
    logged_to_daily_log_id = v_log_id,
    logged_to_daily_log_date = v_log_date
  WHERE id = v_task.id
  RETURNING * INTO v_task;

  RETURN v_task;
END;
$$;

REVOKE ALL ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.complete_qc_task(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_qc_task(uuid, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Row Level Security (Strict Owner-Scoped — ZERO management/developer access)
-- ----------------------------------------------------------------------------

REVOKE ALL ON public.task_drafts, public.qc_tasks, public.chat_sync_state FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.task_drafts, public.qc_tasks, public.chat_sync_state TO authenticated;

ALTER TABLE public.task_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qc_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_sync_state ENABLE ROW LEVEL SECURITY;

-- task_drafts
DROP POLICY IF EXISTS "task_drafts_owner_select" ON public.task_drafts;
CREATE POLICY "task_drafts_owner_select" ON public.task_drafts
  FOR SELECT TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "task_drafts_owner_insert" ON public.task_drafts;
CREATE POLICY "task_drafts_owner_insert" ON public.task_drafts
  FOR INSERT TO authenticated
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "task_drafts_owner_update" ON public.task_drafts;
CREATE POLICY "task_drafts_owner_update" ON public.task_drafts
  FOR UPDATE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "task_drafts_admin_delete" ON public.task_drafts;
CREATE POLICY "task_drafts_admin_delete" ON public.task_drafts
  FOR DELETE TO authenticated
  USING (internal.is_admin());

-- qc_tasks
DROP POLICY IF EXISTS "qc_tasks_owner_select" ON public.qc_tasks;
CREATE POLICY "qc_tasks_owner_select" ON public.qc_tasks
  FOR SELECT TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_tasks_owner_insert" ON public.qc_tasks;
CREATE POLICY "qc_tasks_owner_insert" ON public.qc_tasks
  FOR INSERT TO authenticated
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_tasks_owner_update" ON public.qc_tasks;
CREATE POLICY "qc_tasks_owner_update" ON public.qc_tasks
  FOR UPDATE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

DROP POLICY IF EXISTS "qc_tasks_owner_delete" ON public.qc_tasks;
CREATE POLICY "qc_tasks_owner_delete" ON public.qc_tasks
  FOR DELETE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

-- chat_sync_state
DROP POLICY IF EXISTS "chat_sync_state_owner_all" ON public.chat_sync_state;
CREATE POLICY "chat_sync_state_owner_all" ON public.chat_sync_state
  FOR ALL TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND owner_user_id = (SELECT auth.uid()))
  );

NOTIFY pgrst, 'reload schema';
