-- ============================================================================
-- Migration: Add 'Brainstorming' & 'Recurring Task' statuses to qc_tasks
--            and add optional p_status parameter to promote_task_draft RPC.
-- 100% Idempotent | Safe to run multiple times in Supabase SQL Editor.
-- ============================================================================

-- 1. Update CHECK constraint on public.qc_tasks.status
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'qc_tasks'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.qc_tasks DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;

  ALTER TABLE public.qc_tasks
    ADD CONSTRAINT qc_tasks_status_check
    CHECK (
      status IN (
        'To Do',
        'In Progress',
        'On Hold / Waiting for Data',
        'Brainstorming',
        'Recurring Task',
        'Done'
      )
    );
END $$;

-- 2. Replace promote_task_draft so it accepts optional p_status (default 'To Do')
--    and saves p_notes directly. Dropping the old 5-arg overload avoids
--    ambiguous RPC resolution in PostgREST.
DROP FUNCTION IF EXISTS public.promote_task_draft(uuid, text, uuid, text, text);

CREATE OR REPLACE FUNCTION public.promote_task_draft(
  p_draft_id uuid,
  p_title text DEFAULT NULL,
  p_project_id uuid DEFAULT NULL,
  p_priority text DEFAULT 'Medium',
  p_notes text DEFAULT NULL,
  p_status text DEFAULT 'To Do'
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
  v_status text;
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

  v_status := COALESCE(NULLIF(trim(COALESCE(p_status, '')), ''), 'To Do');
  IF v_status NOT IN ('To Do', 'In Progress', 'On Hold / Waiting for Data', 'Brainstorming', 'Recurring Task') THEN
    RAISE EXCEPTION 'Please choose a valid status.' USING ERRCODE = '22023';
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
    v_status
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

REVOKE ALL ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text, text) TO authenticated;
