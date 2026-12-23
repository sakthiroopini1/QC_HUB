-- ============================================================================
-- Multi-Project QC Engineering Hub — Production PostgreSQL Schema & RLS
-- 100% Idempotent | Supabase PostgreSQL 15+ | Strict Anti-BOLA/IDOR Security
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Private Internal Schema for Role & Project Scoping Helpers
--    Never expose SECURITY DEFINER helpers in public; never read user_metadata.
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS internal;
REVOKE ALL ON SCHEMA internal FROM PUBLIC;
REVOKE ALL ON SCHEMA internal FROM anon;
GRANT USAGE ON SCHEMA internal TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Normalized Core Tables
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  default_environment text NOT NULL DEFAULT 'Beta',
  default_staging_url text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  full_name text NOT NULL DEFAULT '',
  role text NOT NULL CHECK (role IN ('admin', 'qc_engineer', 'management', 'developer')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.project_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.modules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  slug text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug)
);

CREATE TABLE IF NOT EXISTS public.screens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  module_id uuid REFERENCES public.modules(id) ON DELETE SET NULL,
  screen_code text NOT NULL,
  name text NOT NULL,
  route_url text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, screen_code)
);

CREATE TABLE IF NOT EXISTS public.releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  environment text NOT NULL DEFAULT 'Beta' CHECK (environment IN ('Dev', 'Beta', 'Staging', 'Prod')),
  build_version text NOT NULL DEFAULT '',
  git_branch text NOT NULL DEFAULT '',
  staging_url text NOT NULL DEFAULT '',
  signoff_status text NOT NULL DEFAULT 'Pending' CHECK (signoff_status IN ('Pending', 'Approved', 'Approved with Risks', 'Blocked')),
  signoff_notes text NOT NULL DEFAULT '',
  signed_off_by uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  signed_off_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name, environment)
);

CREATE TABLE IF NOT EXISTS public.test_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  module_id uuid REFERENCES public.modules(id) ON DELETE SET NULL,
  screen_id uuid REFERENCES public.screens(id) ON DELETE SET NULL,
  test_code text NOT NULL,
  title text NOT NULL,
  scenario text NOT NULL DEFAULT '',
  test_type text NOT NULL DEFAULT 'Functional',
  execution_type text NOT NULL DEFAULT 'automated' CHECK (execution_type IN ('automated', 'manual')),
  category text NOT NULL DEFAULT 'Functional',
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Critical', 'High', 'Medium', 'Low')),
  preconditions text NOT NULL DEFAULT '',
  test_steps text NOT NULL DEFAULT '',
  expected_result text NOT NULL DEFAULT '',
  spec_file text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, test_code)
);

-- Idempotent column migrations for existing public.test_cases databases
ALTER TABLE public.test_cases
  ADD COLUMN IF NOT EXISTS scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_type text NOT NULL DEFAULT 'Functional',
  ADD COLUMN IF NOT EXISTS preconditions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_steps text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expected_result text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.test_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  release_id uuid REFERENCES public.releases(id) ON DELETE SET NULL,
  environment text NOT NULL DEFAULT 'Beta' CHECK (environment IN ('Dev', 'Beta', 'Staging', 'Prod')),
  staging_url text NOT NULL DEFAULT '',
  git_branch text NOT NULL DEFAULT 'local',
  build_version text NOT NULL DEFAULT '',
  run_type text NOT NULL DEFAULT 'automated' CHECK (run_type IN ('automated', 'manual', 'hybrid')),
  run_label text NOT NULL DEFAULT '',
  module_scope text NOT NULL DEFAULT 'All Modules',
  total_tests integer NOT NULL DEFAULT 0 CHECK (total_tests >= 0),
  passed integer NOT NULL DEFAULT 0 CHECK (passed >= 0),
  failed integer NOT NULL DEFAULT 0 CHECK (failed >= 0),
  skipped integer NOT NULL DEFAULT 0 CHECK (skipped >= 0),
  blocked integer NOT NULL DEFAULT 0 CHECK (blocked >= 0),
  flaky integer NOT NULL DEFAULT 0 CHECK (flaky >= 0),
  new_bugs_count integer NOT NULL DEFAULT 0 CHECK (new_bugs_count >= 0),
  existing_issues_count integer NOT NULL DEFAULT 0 CHECK (existing_issues_count >= 0),
  annotated_bugs_count integer NOT NULL DEFAULT 0 CHECK (annotated_bugs_count >= 0),
  retested_passed_count integer NOT NULL DEFAULT 0 CHECK (retested_passed_count >= 0),
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  screenshot_path text,
  notes text NOT NULL DEFAULT '',
  review_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  executed_by uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  executed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotent column migration for existing databases
ALTER TABLE public.test_runs
  ADD COLUMN IF NOT EXISTS review_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS retested_passed_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.test_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.test_runs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  test_case_id uuid REFERENCES public.test_cases(id) ON DELETE SET NULL,
  module_id uuid REFERENCES public.modules(id) ON DELETE SET NULL,
  screen_id uuid REFERENCES public.screens(id) ON DELETE SET NULL,
  test_code text NOT NULL,
  title text NOT NULL,
  scenario text NOT NULL DEFAULT '',
  test_type text NOT NULL DEFAULT 'Functional',
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Critical', 'High', 'Medium', 'Low')),
  preconditions text NOT NULL DEFAULT '',
  test_steps text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('passed', 'failed', 'skipped', 'blocked')),
  failure_classification text CHECK (failure_classification IS NULL OR failure_classification IN ('New Bug', 'Existing Known Issue')),
  is_regression boolean NOT NULL DEFAULT false,
  is_flaky boolean NOT NULL DEFAULT false,
  duration_ms integer NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  expected_result text NOT NULL DEFAULT '',
  actual_result text NOT NULL DEFAULT '',
  error_message text NOT NULL DEFAULT '',
  screenshot_path text,
  annotations jsonb NOT NULL DEFAULT '[]'::jsonb,
  executed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotent column migrations for existing public.test_results databases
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

CREATE TABLE IF NOT EXISTS public.bugs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  module_id uuid REFERENCES public.modules(id) ON DELETE SET NULL,
  screen_id uuid REFERENCES public.screens(id) ON DELETE SET NULL,
  release_found_id uuid REFERENCES public.releases(id) ON DELETE SET NULL,
  release_verified_id uuid REFERENCES public.releases(id) ON DELETE SET NULL,
  test_case_id uuid REFERENCES public.test_cases(id) ON DELETE SET NULL,
  test_result_id uuid REFERENCES public.test_results(id) ON DELETE SET NULL,
  bug_key text NOT NULL,
  tc_id text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT 'Functional',
  test_type text NOT NULL DEFAULT 'Functional',
  priority text NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Critical', 'High', 'Medium', 'Low')),
  severity text NOT NULL DEFAULT 'Medium' CHECK (severity IN ('Critical', 'High', 'Medium', 'Low')),
  title text NOT NULL,
  scenario text NOT NULL DEFAULT '',
  preconditions text NOT NULL DEFAULT '',
  test_steps text NOT NULL DEFAULT '',
  expected_result text NOT NULL DEFAULT '',
  actual_result text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  repro_steps text NOT NULL DEFAULT '',
  staging_url text NOT NULL DEFAULT '',
  git_branch text NOT NULL DEFAULT '',
  build_version text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In Progress', 'Ready for Retest', 'Verified / Closed')),
  source text NOT NULL DEFAULT 'manual',
  run_count integer NOT NULL DEFAULT 1 CHECK (run_count >= 1),
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  screenshot_paths text[] NOT NULL DEFAULT '{}',
  reported_by uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  verified_by uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ready_for_retest_at timestamptz,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, bug_key)
);

-- Idempotent column migrations for existing public.bugs databases
ALTER TABLE public.bugs
  ADD COLUMN IF NOT EXISTS tc_id text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_type text NOT NULL DEFAULT 'Functional',
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'Medium',
  ADD COLUMN IF NOT EXISTS scenario text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS preconditions text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS test_steps text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS expected_result text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS actual_result text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS run_count integer NOT NULL DEFAULT 1;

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

CREATE TABLE IF NOT EXISTS public.bug_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bug_id uuid NOT NULL REFERENCES public.bugs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  author_id uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  author_role text NOT NULL DEFAULT 'qc_engineer' CHECK (author_role IN ('admin', 'qc_engineer', 'management', 'developer')),
  body text NOT NULL CHECK (char_length(trim(body)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.daily_work_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  projects_touched uuid[] NOT NULL DEFAULT '{}',
  log_date date NOT NULL,
  status text NOT NULL DEFAULT 'Published' CHECK (status IN ('Draft', 'Published')),
  staging_url text NOT NULL DEFAULT '',
  git_branch text NOT NULL DEFAULT '',
  build_version text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  project_accomplishments jsonb NOT NULL DEFAULT '[]'::jsonb,
  threads_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  off_chat_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
  new_tests_added_count integer NOT NULL DEFAULT 0 CHECK (new_tests_added_count >= 0),
  bugs_logged_count integer NOT NULL DEFAULT 0 CHECK (bugs_logged_count >= 0),
  bugs_verified_count integer NOT NULL DEFAULT 0 CHECK (bugs_verified_count >= 0),
  blockers text NOT NULL DEFAULT '',
  next_day_plan text NOT NULL DEFAULT '',
  logged_by uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (log_date, logged_by)
);

CREATE TABLE IF NOT EXISTS public.audit_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  release_id uuid REFERENCES public.releases(id) ON DELETE SET NULL,
  environment text NOT NULL DEFAULT 'Beta' CHECK (environment IN ('Dev', 'Beta', 'Staging', 'Prod')),
  build_version text NOT NULL DEFAULT '',
  viewport text NOT NULL DEFAULT '1440x900',
  cache_mode text NOT NULL DEFAULT 'cold-cache',
  total_screens integer NOT NULL DEFAULT 0 CHECK (total_screens >= 0),
  median_ttfb_ms numeric(10, 2),
  median_fcp_ms numeric(10, 2),
  median_load_ms numeric(10, 2),
  median_page_weight_kb numeric(10, 2),
  avg_ux_score numeric(5, 2),
  batch_global_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  executed_by uuid REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  executed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.audit_screen_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  audit_run_id uuid NOT NULL REFERENCES public.audit_runs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  module_id uuid REFERENCES public.modules(id) ON DELETE SET NULL,
  screen_id uuid REFERENCES public.screens(id) ON DELETE SET NULL,
  screen_code text NOT NULL,
  screen_name text NOT NULL,
  route_url text NOT NULL DEFAULT '',
  ttfb_ms numeric(10, 2),
  fcp_ms numeric(10, 2),
  dom_content_loaded_ms numeric(10, 2),
  load_event_end_ms numeric(10, 2),
  effective_full_load_ms numeric(10, 2),
  total_page_weight_kb numeric(10, 2),
  resource_count integer NOT NULL DEFAULT 0,
  failed_requests_count integer NOT NULL DEFAULT 0,
  horizontal_overflow boolean NOT NULL DEFAULT false,
  small_targets_count integer NOT NULL DEFAULT 0,
  ux_score_pct numeric(5, 2),
  ux_scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  defects jsonb NOT NULL DEFAULT '[]'::jsonb,
  ux_improvements jsonb NOT NULL DEFAULT '[]'::jsonb,
  clean_categories text[] NOT NULL DEFAULT '{}',
  screenshot_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (audit_run_id, screen_code)
);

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
  status text NOT NULL DEFAULT 'To Do' CHECK (status IN ('To Do', 'In Progress', 'On Hold / Waiting for Data', 'Brainstorming', 'Recurring Task', 'Done')),
  due_date date,
  completed_at timestamptz,
  logged_to_daily_log_id uuid REFERENCES public.daily_work_logs(id) ON DELETE SET NULL,
  logged_to_daily_log_date date,
  total_time_seconds integer NOT NULL DEFAULT 0 CHECK (total_time_seconds >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Idempotent column migration for existing public.qc_tasks databases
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
-- 3. Performance Indexes
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_project_members_user_project
  ON public.project_members (user_id, project_id);

CREATE INDEX IF NOT EXISTS idx_modules_project
  ON public.modules (project_id);

CREATE INDEX IF NOT EXISTS idx_screens_project_module
  ON public.screens (project_id, module_id);

CREATE INDEX IF NOT EXISTS idx_releases_project_env
  ON public.releases (project_id, environment);

CREATE INDEX IF NOT EXISTS idx_test_cases_project_module
  ON public.test_cases (project_id, module_id) WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_test_runs_proj_env_branch
  ON public.test_runs (project_id, environment, git_branch);

CREATE INDEX IF NOT EXISTS idx_test_runs_executed_at
  ON public.test_runs (project_id, executed_at DESC);

CREATE INDEX IF NOT EXISTS idx_test_results_proj_tc_exec
  ON public.test_results (project_id, test_case_id, executed_at DESC);

CREATE INDEX IF NOT EXISTS idx_test_results_run_status
  ON public.test_results (run_id, status);

CREATE INDEX IF NOT EXISTS idx_bugs_proj_status_sev
  ON public.bugs (project_id, status, severity);

CREATE INDEX IF NOT EXISTS idx_bugs_proj_tc_id
  ON public.bugs (project_id, tc_id) WHERE tc_id <> '';

CREATE INDEX IF NOT EXISTS idx_test_results_run_priority
  ON public.test_results (run_id, priority);

CREATE INDEX IF NOT EXISTS idx_bugs_closed_at
  ON public.bugs (project_id, closed_at DESC) WHERE closed_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bug_comments_bug_created
  ON public.bug_comments (bug_id, created_at);

CREATE INDEX IF NOT EXISTS idx_daily_work_logs_user_date
  ON public.daily_work_logs (logged_by, log_date DESC);

CREATE INDEX IF NOT EXISTS idx_audit_runs_project_exec
  ON public.audit_runs (project_id, executed_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_screen_results_run_proj
  ON public.audit_screen_results (audit_run_id, project_id);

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

CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_task_created
  ON public.qc_task_time_logs (task_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_qc_task_time_logs_owner_active_timer
  ON public.qc_task_time_logs (owner_user_id)
  WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_qc_task_time_logs_owner_started
  ON public.qc_task_time_logs (owner_user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_sync_state_owner
  ON public.chat_sync_state (owner_user_id, last_synced_at DESC);

-- ----------------------------------------------------------------------------
-- 4. Private Security Helper Functions (in non-exposed internal schema)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION internal.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT up.role
  FROM public.user_profiles up
  WHERE up.id = (SELECT auth.uid())
    AND up.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION internal.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(internal.current_user_role() = 'admin', false);
$$;

CREATE OR REPLACE FUNCTION internal.is_qc_staff()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(internal.current_user_role() IN ('admin', 'qc_engineer'), false);
$$;

CREATE OR REPLACE FUNCTION internal.is_management_or_qc()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(internal.current_user_role() IN ('admin', 'qc_engineer', 'management'), false);
$$;

CREATE OR REPLACE FUNCTION internal.has_project_access(p_project_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (SELECT auth.uid()) IS NULL THEN false
    WHEN internal.current_user_role() IN ('admin', 'management') THEN true
    WHEN p_project_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.project_members pm
      WHERE pm.project_id = p_project_id
        AND pm.user_id = (SELECT auth.uid())
    )
  END;
$$;

CREATE OR REPLACE FUNCTION internal.has_any_project_access(p_project_ids uuid[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (SELECT auth.uid()) IS NULL THEN false
    WHEN internal.current_user_role() IN ('admin', 'management') THEN true
    WHEN p_project_ids IS NULL OR cardinality(p_project_ids) = 0 THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.project_members pm
      WHERE pm.user_id = (SELECT auth.uid())
        AND pm.project_id = ANY (p_project_ids)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION internal.developer_can_view_screenshot(p_object_name text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_folder text;
  v_project_id uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RETURN false;
  END IF;

  v_folder := split_part(p_object_name, '/', 1);
  BEGIN
    v_project_id := v_folder::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM public.project_members pm
    WHERE pm.project_id = v_project_id
      AND pm.user_id = (SELECT auth.uid())
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.bugs b
    WHERE b.project_id = v_project_id
      AND p_object_name = ANY (b.screenshot_paths)
  );
END;
$$;

REVOKE ALL ON FUNCTION internal.current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.is_admin() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.is_qc_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.is_management_or_qc() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.has_project_access(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.has_any_project_access(uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION internal.developer_can_view_screenshot(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION internal.current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION internal.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION internal.is_qc_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION internal.is_management_or_qc() TO authenticated;
GRANT EXECUTE ON FUNCTION internal.has_project_access(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION internal.has_any_project_access(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION internal.developer_can_view_screenshot(text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Triggers (Bug Lifecycle, Timestamps, Comment Integrity)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION internal.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION internal.bugs_lifecycle_trigger()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();

  IF TG_OP = 'UPDATE' THEN
    -- Auto-increment reopen_count when moving from Ready for Retest or Verified / Closed back to Open
    IF OLD.status IN ('Ready for Retest', 'Verified / Closed') AND NEW.status = 'Open' THEN
      NEW.reopen_count := COALESCE(OLD.reopen_count, 0) + 1;
      NEW.closed_at := NULL;
    END IF;

    -- Stamp ready_for_retest_at when transitioning into Ready for Retest
    IF NEW.status = 'Ready for Retest' AND OLD.status IS DISTINCT FROM 'Ready for Retest' THEN
      NEW.ready_for_retest_at := now();
    END IF;

    -- Stamp closed_at when marked Verified / Closed
    IF NEW.status = 'Verified / Closed' AND OLD.status IS DISTINCT FROM 'Verified / Closed' THEN
      NEW.closed_at := now();
    ELSIF NEW.status <> 'Verified / Closed' AND OLD.status = 'Verified / Closed' THEN
      NEW.closed_at := NULL;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status = 'Ready for Retest' AND NEW.ready_for_retest_at IS NULL THEN
      NEW.ready_for_retest_at := now();
    END IF;
    IF NEW.status = 'Verified / Closed' AND NEW.closed_at IS NULL THEN
      NEW.closed_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION internal.bug_comments_integrity_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_bug_project_id uuid;
  v_role text;
BEGIN
  SELECT b.project_id INTO v_bug_project_id
  FROM public.bugs b
  WHERE b.id = NEW.bug_id;

  IF v_bug_project_id IS NULL THEN
    RAISE EXCEPTION 'This bug could not be found. It may have been removed.';
  END IF;

  NEW.project_id := v_bug_project_id;

  IF (SELECT auth.uid()) IS NOT NULL THEN
    NEW.author_id := (SELECT auth.uid());
    v_role := internal.current_user_role();
    IF v_role IS NOT NULL THEN
      NEW.author_role := v_role;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bugs_lifecycle ON public.bugs;
CREATE TRIGGER trg_bugs_lifecycle
  BEFORE INSERT OR UPDATE ON public.bugs
  FOR EACH ROW
  EXECUTE FUNCTION internal.bugs_lifecycle_trigger();

DROP TRIGGER IF EXISTS trg_bug_comments_integrity ON public.bug_comments;
CREATE TRIGGER trg_bug_comments_integrity
  BEFORE INSERT ON public.bug_comments
  FOR EACH ROW
  EXECUTE FUNCTION internal.bug_comments_integrity_trigger();

DROP TRIGGER IF EXISTS trg_projects_updated_at ON public.projects;
CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_releases_updated_at ON public.releases;
CREATE TRIGGER trg_releases_updated_at
  BEFORE UPDATE ON public.releases
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_profiles_updated_at ON public.user_profiles;
CREATE TRIGGER trg_user_profiles_updated_at
  BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_test_cases_updated_at ON public.test_cases;
CREATE TRIGGER trg_test_cases_updated_at
  BEFORE UPDATE ON public.test_cases
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_daily_work_logs_updated_at ON public.daily_work_logs;
CREATE TRIGGER trg_daily_work_logs_updated_at
  BEFORE UPDATE ON public.daily_work_logs
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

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

DROP TRIGGER IF EXISTS trg_task_drafts_updated_at ON public.task_drafts;
CREATE TRIGGER trg_task_drafts_updated_at
  BEFORE UPDATE ON public.task_drafts
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

DROP TRIGGER IF EXISTS trg_qc_tasks_lifecycle ON public.qc_tasks;
CREATE TRIGGER trg_qc_tasks_lifecycle
  BEFORE INSERT OR UPDATE ON public.qc_tasks
  FOR EACH ROW EXECUTE FUNCTION internal.qc_tasks_lifecycle_trigger();

DROP TRIGGER IF EXISTS trg_qc_task_time_logs_before_write ON public.qc_task_time_logs;
CREATE TRIGGER trg_qc_task_time_logs_before_write
  BEFORE INSERT OR UPDATE ON public.qc_task_time_logs
  FOR EACH ROW EXECUTE FUNCTION internal.qc_task_time_logs_before_write();

DROP TRIGGER IF EXISTS trg_qc_task_time_logs_after_change ON public.qc_task_time_logs;
CREATE TRIGGER trg_qc_task_time_logs_after_change
  AFTER INSERT OR UPDATE OR DELETE ON public.qc_task_time_logs
  FOR EACH ROW EXECUTE FUNCTION internal.qc_task_time_logs_after_change();

DROP TRIGGER IF EXISTS trg_chat_sync_state_updated_at ON public.chat_sync_state;
CREATE TRIGGER trg_chat_sync_state_updated_at
  BEFORE UPDATE ON public.chat_sync_state
  FOR EACH ROW EXECUTE FUNCTION internal.set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. Locked-Down Developer Bug Update RPC
--    Explicit search_path='', parameterized SQL, verifies project_members,
--    and strictly blocks setting Verified / Closed or Open.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.developer_update_bug(
  p_bug_id uuid,
  p_status text,
  p_note text DEFAULT NULL
)
RETURNS public.bugs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid;
  v_role text;
  v_bug public.bugs%ROWTYPE;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Please sign in again to continue.' USING ERRCODE = '42501';
  END IF;

  v_role := internal.current_user_role();
  IF v_role IS DISTINCT FROM 'developer' THEN
    RAISE EXCEPTION 'Only developers can make this change.' USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('In Progress', 'Ready for Retest') THEN
    RAISE EXCEPTION 'As a developer, you can only change a bug''s status to "In Progress" or "Ready for Retest."'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.* INTO v_bug
  FROM public.bugs b
  WHERE b.id = p_bug_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This bug wasn''t found, or you don''t have permission to edit it.' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.project_members pm
    WHERE pm.project_id = v_bug.project_id
      AND pm.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'This bug wasn''t found, or you don''t have permission to edit it.' USING ERRCODE = '42501';
  END IF;

  IF v_bug.status = 'Verified / Closed' THEN
    RAISE EXCEPTION 'This bug is already closed and can''t be edited.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.bugs
  SET status = p_status
  WHERE id = p_bug_id
  RETURNING * INTO v_bug;

  IF p_note IS NOT NULL AND char_length(trim(p_note)) > 0 THEN
    INSERT INTO public.bug_comments (bug_id, project_id, author_id, author_role, body)
    VALUES (p_bug_id, v_bug.project_id, v_uid, 'developer', trim(p_note));
  END IF;

  RETURN v_bug;
END;
$$;

REVOKE ALL ON FUNCTION public.developer_update_bug(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.developer_update_bug(uuid, text, text) TO authenticated;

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

REVOKE ALL ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_task_draft(uuid, text, uuid, text, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.complete_qc_task(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_qc_task(uuid, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (RLS) on Every Table in public
-- ----------------------------------------------------------------------------

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.modules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.screens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bugs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bug_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_work_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_screen_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qc_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qc_task_time_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_sync_state ENABLE ROW LEVEL SECURITY;

-- projects
DROP POLICY IF EXISTS "projects_select" ON public.projects;
CREATE POLICY "projects_select" ON public.projects
  FOR SELECT TO authenticated
  USING (internal.has_project_access(id));

DROP POLICY IF EXISTS "projects_admin_write" ON public.projects;
CREATE POLICY "projects_admin_write" ON public.projects
  FOR ALL TO authenticated
  USING (internal.is_admin())
  WITH CHECK (internal.is_admin());

-- user_profiles
DROP POLICY IF EXISTS "user_profiles_select" ON public.user_profiles;
CREATE POLICY "user_profiles_select" ON public.user_profiles
  FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR internal.is_management_or_qc()
  );

DROP POLICY IF EXISTS "user_profiles_admin_write" ON public.user_profiles;
CREATE POLICY "user_profiles_admin_write" ON public.user_profiles
  FOR ALL TO authenticated
  USING (internal.is_admin())
  WITH CHECK (internal.is_admin());

-- project_members
DROP POLICY IF EXISTS "project_members_select" ON public.project_members;
CREATE POLICY "project_members_select" ON public.project_members
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR internal.is_management_or_qc()
  );

DROP POLICY IF EXISTS "project_members_admin_write" ON public.project_members;
CREATE POLICY "project_members_admin_write" ON public.project_members
  FOR ALL TO authenticated
  USING (internal.is_admin())
  WITH CHECK (internal.is_admin());

-- modules (all assigned roles need module names for bugs/overview)
DROP POLICY IF EXISTS "modules_select" ON public.modules;
CREATE POLICY "modules_select" ON public.modules
  FOR SELECT TO authenticated
  USING (internal.has_project_access(project_id));

DROP POLICY IF EXISTS "modules_qc_write" ON public.modules;
CREATE POLICY "modules_qc_write" ON public.modules
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- screens (all assigned roles need screen names for bugs/overview)
DROP POLICY IF EXISTS "screens_select" ON public.screens;
CREATE POLICY "screens_select" ON public.screens
  FOR SELECT TO authenticated
  USING (internal.has_project_access(project_id));

DROP POLICY IF EXISTS "screens_qc_write" ON public.screens;
CREATE POLICY "screens_qc_write" ON public.screens
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- releases (ZERO developer access)
DROP POLICY IF EXISTS "releases_select" ON public.releases;
CREATE POLICY "releases_select" ON public.releases
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "releases_qc_write" ON public.releases;
CREATE POLICY "releases_qc_write" ON public.releases
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- test_cases (ZERO developer access)
DROP POLICY IF EXISTS "test_cases_select" ON public.test_cases;
CREATE POLICY "test_cases_select" ON public.test_cases
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "test_cases_qc_write" ON public.test_cases;
CREATE POLICY "test_cases_qc_write" ON public.test_cases
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- test_runs (ZERO developer access)
DROP POLICY IF EXISTS "test_runs_select" ON public.test_runs;
CREATE POLICY "test_runs_select" ON public.test_runs
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "test_runs_qc_write" ON public.test_runs;
CREATE POLICY "test_runs_qc_write" ON public.test_runs
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- test_results (ZERO developer access)
DROP POLICY IF EXISTS "test_results_select" ON public.test_results;
CREATE POLICY "test_results_select" ON public.test_results
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "test_results_qc_write" ON public.test_results;
CREATE POLICY "test_results_qc_write" ON public.test_results
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- bugs (developer = SELECT on assigned projects ONLY; mutations via developer_update_bug RPC)
DROP POLICY IF EXISTS "bugs_select" ON public.bugs;
CREATE POLICY "bugs_select" ON public.bugs
  FOR SELECT TO authenticated
  USING (internal.has_project_access(project_id));

DROP POLICY IF EXISTS "bugs_qc_insert" ON public.bugs;
CREATE POLICY "bugs_qc_insert" ON public.bugs
  FOR INSERT TO authenticated
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "bugs_qc_update" ON public.bugs;
CREATE POLICY "bugs_qc_update" ON public.bugs
  FOR UPDATE TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "bugs_admin_delete" ON public.bugs;
CREATE POLICY "bugs_admin_delete" ON public.bugs
  FOR DELETE TO authenticated
  USING (internal.is_admin());

-- bug_comments (developer = SELECT & INSERT on assigned projects' bugs ONLY)
DROP POLICY IF EXISTS "bug_comments_select" ON public.bug_comments;
CREATE POLICY "bug_comments_select" ON public.bug_comments
  FOR SELECT TO authenticated
  USING (internal.has_project_access(project_id));

DROP POLICY IF EXISTS "bug_comments_insert" ON public.bug_comments;
CREATE POLICY "bug_comments_insert" ON public.bug_comments
  FOR INSERT TO authenticated
  WITH CHECK (
    internal.current_user_role() IN ('admin', 'qc_engineer', 'developer')
    AND EXISTS (
      SELECT 1
      FROM public.bugs b
      WHERE b.id = bug_id
        AND internal.has_project_access(b.project_id)
    )
  );

DROP POLICY IF EXISTS "bug_comments_admin_delete" ON public.bug_comments;
CREATE POLICY "bug_comments_admin_delete" ON public.bug_comments
  FOR DELETE TO authenticated
  USING (internal.is_admin());

-- daily_work_logs (ZERO developer access)
DROP POLICY IF EXISTS "daily_work_logs_select" ON public.daily_work_logs;
CREATE POLICY "daily_work_logs_select" ON public.daily_work_logs
  FOR SELECT TO authenticated
  USING (
    internal.current_user_role() IN ('admin', 'management')
    OR (
      internal.current_user_role() = 'qc_engineer'
      AND (
        logged_by = (SELECT auth.uid())
        OR internal.has_project_access(project_id)
        OR internal.has_any_project_access(projects_touched)
      )
    )
  );

DROP POLICY IF EXISTS "daily_work_logs_qc_insert" ON public.daily_work_logs;
CREATE POLICY "daily_work_logs_qc_insert" ON public.daily_work_logs
  FOR INSERT TO authenticated
  WITH CHECK (
    internal.is_admin()
    OR (
      internal.current_user_role() = 'qc_engineer'
      AND logged_by = (SELECT auth.uid())
      AND (project_id IS NULL OR internal.has_project_access(project_id))
    )
  );

DROP POLICY IF EXISTS "daily_work_logs_qc_update" ON public.daily_work_logs;
CREATE POLICY "daily_work_logs_qc_update" ON public.daily_work_logs
  FOR UPDATE TO authenticated
  USING (
    internal.is_admin()
    OR (internal.current_user_role() = 'qc_engineer' AND logged_by = (SELECT auth.uid()))
  )
  WITH CHECK (
    internal.is_admin()
    OR (
      internal.current_user_role() = 'qc_engineer'
      AND logged_by = (SELECT auth.uid())
      AND (project_id IS NULL OR internal.has_project_access(project_id))
    )
  );

DROP POLICY IF EXISTS "daily_work_logs_admin_delete" ON public.daily_work_logs;
CREATE POLICY "daily_work_logs_admin_delete" ON public.daily_work_logs
  FOR DELETE TO authenticated
  USING (internal.is_admin());

-- audit_runs (ZERO developer access)
DROP POLICY IF EXISTS "audit_runs_select" ON public.audit_runs;
CREATE POLICY "audit_runs_select" ON public.audit_runs
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "audit_runs_qc_write" ON public.audit_runs;
CREATE POLICY "audit_runs_qc_write" ON public.audit_runs
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- audit_screen_results (ZERO developer access)
DROP POLICY IF EXISTS "audit_screen_results_select" ON public.audit_screen_results;
CREATE POLICY "audit_screen_results_select" ON public.audit_screen_results
  FOR SELECT TO authenticated
  USING (internal.is_management_or_qc() AND internal.has_project_access(project_id));

DROP POLICY IF EXISTS "audit_screen_results_qc_write" ON public.audit_screen_results;
CREATE POLICY "audit_screen_results_qc_write" ON public.audit_screen_results
  FOR ALL TO authenticated
  USING (internal.is_qc_staff() AND internal.has_project_access(project_id))
  WITH CHECK (internal.is_qc_staff() AND internal.has_project_access(project_id));

-- task_drafts (strictly owner-scoped — ZERO management or developer access)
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

-- qc_tasks (strictly owner-scoped — ZERO management or developer access)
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

-- qc_task_time_logs (strictly owner-scoped — ZERO management or developer access)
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

-- chat_sync_state (strictly owner-scoped)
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

-- ----------------------------------------------------------------------------
-- 8. Analytics Views (All WITH (security_invoker = true) — Never Bypass RLS)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_test_case_latest_status
WITH (security_invoker = true)
AS
WITH ranked AS (
  SELECT
    tr.project_id,
    tr.test_case_id,
    tr.test_code,
    tr.status,
    tr.failure_classification,
    tr.is_regression,
    tr.is_flaky,
    tr.executed_at,
    tr.run_id,
    ROW_NUMBER() OVER (
      PARTITION BY tr.project_id, tr.test_case_id
      ORDER BY tr.executed_at DESC, tr.created_at DESC
    ) AS rn
  FROM public.test_results tr
  WHERE tr.test_case_id IS NOT NULL
)
SELECT
  r.project_id,
  r.test_case_id,
  MAX(r.test_code) FILTER (WHERE r.rn = 1) AS test_code,
  MAX(r.status) FILTER (WHERE r.rn = 1) AS latest_status,
  MAX(r.failure_classification) FILTER (WHERE r.rn = 1) AS latest_failure_classification,
  BOOL_OR(r.is_regression) FILTER (WHERE r.rn = 1) AS latest_is_regression,
  BOOL_OR(r.is_flaky) FILTER (WHERE r.rn = 1) AS latest_is_flaky,
  MAX(r.executed_at) FILTER (WHERE r.rn = 1) AS last_executed_at,
  MAX(r.run_id::text) FILTER (WHERE r.rn = 1)::uuid AS latest_run_id,
  ARRAY_AGG(r.status ORDER BY r.executed_at ASC) FILTER (WHERE r.rn <= 5) AS recent_5_statuses
FROM ranked r
WHERE r.rn <= 5
GROUP BY r.project_id, r.test_case_id;

CREATE OR REPLACE VIEW public.v_weekly_velocity
WITH (security_invoker = true)
AS
WITH weeks AS (
  SELECT project_id, date_trunc('week', log_date::timestamp)::date AS week_start
  FROM public.daily_work_logs
  WHERE project_id IS NOT NULL
  UNION
  SELECT project_id, date_trunc('week', created_at)::date AS week_start
  FROM public.test_cases
  UNION
  SELECT project_id, date_trunc('week', first_seen_at)::date AS week_start
  FROM public.bugs
  UNION
  SELECT project_id, date_trunc('week', closed_at)::date AS week_start
  FROM public.bugs
  WHERE closed_at IS NOT NULL
),
daily_cov AS (
  SELECT
    project_id,
    date_trunc('week', log_date::timestamp)::date AS week_start,
    COALESCE(SUM(new_tests_added_count), 0)::integer AS logged_new_tests
  FROM public.daily_work_logs
  WHERE project_id IS NOT NULL
  GROUP BY project_id, date_trunc('week', log_date::timestamp)::date
),
case_cov AS (
  SELECT
    project_id,
    date_trunc('week', created_at)::date AS week_start,
    COUNT(*) FILTER (WHERE execution_type = 'automated')::integer AS automated_cases_created,
    COUNT(*)::integer AS total_cases_created
  FROM public.test_cases
  GROUP BY project_id, date_trunc('week', created_at)::date
),
bugs_opened AS (
  SELECT
    project_id,
    date_trunc('week', first_seen_at)::date AS week_start,
    COUNT(*)::integer AS defects_opened
  FROM public.bugs
  GROUP BY project_id, date_trunc('week', first_seen_at)::date
),
bugs_closed AS (
  SELECT
    project_id,
    date_trunc('week', closed_at)::date AS week_start,
    COUNT(*)::integer AS defects_resolved
  FROM public.bugs
  WHERE status = 'Verified / Closed' AND closed_at IS NOT NULL
  GROUP BY project_id, date_trunc('week', closed_at)::date
)
SELECT
  w.project_id,
  w.week_start,
  TO_CHAR(w.week_start, '"W"IW') AS iso_week_label,
  GREATEST(COALESCE(dc.logged_new_tests, 0), COALESCE(cc.automated_cases_created, 0)) AS new_coverage_added,
  COALESCE(dc.logged_new_tests, 0) AS logged_new_tests,
  COALESCE(cc.automated_cases_created, 0) AS automated_cases_created,
  COALESCE(bo.defects_opened, 0) AS defects_opened,
  COALESCE(bc.defects_resolved, 0) AS defects_resolved
FROM weeks w
LEFT JOIN daily_cov dc ON dc.project_id = w.project_id AND dc.week_start = w.week_start
LEFT JOIN case_cov cc ON cc.project_id = w.project_id AND cc.week_start = w.week_start
LEFT JOIN bugs_opened bo ON bo.project_id = w.project_id AND bo.week_start = w.week_start
LEFT JOIN bugs_closed bc ON bc.project_id = w.project_id AND bc.week_start = w.week_start
ORDER BY w.week_start ASC;

CREATE OR REPLACE VIEW public.v_daily_activity_calendar
WITH (security_invoker = true)
AS
WITH run_days AS (
  SELECT
    project_id,
    executed_at::date AS activity_date,
    COUNT(*)::integer AS runs_count,
    COALESCE(SUM(total_tests), 0)::integer AS tests_executed
  FROM public.test_runs
  GROUP BY project_id, executed_at::date
),
bug_days AS (
  SELECT
    project_id,
    first_seen_at::date AS activity_date,
    COUNT(*)::integer AS bugs_logged
  FROM public.bugs
  GROUP BY project_id, first_seen_at::date
),
verify_days AS (
  SELECT
    project_id,
    closed_at::date AS activity_date,
    COUNT(*)::integer AS bugs_verified
  FROM public.bugs
  WHERE closed_at IS NOT NULL
  GROUP BY project_id, closed_at::date
),
all_days AS (
  SELECT project_id, activity_date FROM run_days
  UNION
  SELECT project_id, activity_date FROM bug_days
  UNION
  SELECT project_id, activity_date FROM verify_days
)
SELECT
  ad.project_id,
  ad.activity_date,
  COALESCE(rd.runs_count, 0) AS runs_count,
  COALESCE(rd.tests_executed, 0) AS tests_executed,
  COALESCE(bd.bugs_logged, 0) AS bugs_logged,
  COALESCE(vd.bugs_verified, 0) AS bugs_verified,
  (COALESCE(rd.runs_count, 0) * 3 + COALESCE(bd.bugs_logged, 0) * 2 + COALESCE(vd.bugs_verified, 0) * 2)::integer AS activity_score
FROM all_days ad
LEFT JOIN run_days rd ON rd.project_id = ad.project_id AND rd.activity_date = ad.activity_date
LEFT JOIN bug_days bd ON bd.project_id = ad.project_id AND bd.activity_date = ad.activity_date
LEFT JOIN verify_days vd ON vd.project_id = ad.project_id AND vd.activity_date = ad.activity_date;

CREATE OR REPLACE VIEW public.v_qc_engineer_contribution
WITH (security_invoker = true)
AS
WITH run_stats AS (
  SELECT
    executed_by AS user_id,
    COALESCE(SUM(total_tests), 0)::integer AS tests_executed,
    COALESCE(SUM(passed), 0)::integer AS tests_passed,
    COUNT(DISTINCT project_id)::integer AS projects_run_count
  FROM public.test_runs
  WHERE executed_by IS NOT NULL
  GROUP BY executed_by
),
bug_reported AS (
  SELECT
    reported_by AS user_id,
    COUNT(*)::integer AS bugs_identified
  FROM public.bugs
  WHERE reported_by IS NOT NULL
  GROUP BY reported_by
),
bug_verified AS (
  SELECT
    verified_by AS user_id,
    COUNT(*)::integer AS bugs_verified
  FROM public.bugs
  WHERE verified_by IS NOT NULL AND status = 'Verified / Closed'
  GROUP BY verified_by
),
assigned AS (
  SELECT
    pm.user_id,
    ARRAY_AGG(DISTINCT p.name ORDER BY p.name) AS assigned_projects
  FROM public.project_members pm
  JOIN public.projects p ON p.id = pm.project_id
  GROUP BY pm.user_id
)
SELECT
  up.id AS user_id,
  up.full_name,
  up.email,
  up.role,
  COALESCE(rs.tests_executed, 0) AS tests_executed,
  COALESCE(br.bugs_identified, 0) AS bugs_identified,
  COALESCE(bv.bugs_verified, 0) AS bugs_verified,
  CASE
    WHEN COALESCE(rs.tests_executed, 0) > 0
      THEN ROUND((rs.tests_passed::numeric / rs.tests_executed::numeric) * 100, 1)
    ELSE 0
  END AS pass_rate_pct,
  COALESCE(a.assigned_projects, '{}'::text[]) AS assigned_projects
FROM public.user_profiles up
LEFT JOIN run_stats rs ON rs.user_id = up.id
LEFT JOIN bug_reported br ON br.user_id = up.id
LEFT JOIN bug_verified bv ON bv.user_id = up.id
LEFT JOIN assigned a ON a.user_id = up.id
WHERE up.role IN ('admin', 'qc_engineer') AND up.is_active = true;

CREATE OR REPLACE VIEW public.v_bug_intelligence
WITH (security_invoker = true)
AS
SELECT
  b.project_id,
  COUNT(*) FILTER (WHERE b.status <> 'Verified / Closed')::integer AS open_total,
  COUNT(*) FILTER (WHERE b.status <> 'Verified / Closed' AND b.severity = 'Critical')::integer AS open_critical,
  COUNT(*) FILTER (WHERE b.status <> 'Verified / Closed' AND b.severity = 'High')::integer AS open_high,
  COUNT(*) FILTER (WHERE b.status <> 'Verified / Closed' AND b.severity = 'Medium')::integer AS open_medium,
  COUNT(*) FILTER (WHERE b.status <> 'Verified / Closed' AND b.severity = 'Low')::integer AS open_low,
  COUNT(*) FILTER (WHERE b.status = 'Open')::integer AS status_open,
  COUNT(*) FILTER (WHERE b.status = 'In Progress')::integer AS status_in_progress,
  COUNT(*) FILTER (WHERE b.status = 'Ready for Retest')::integer AS status_ready_retest,
  COUNT(*) FILTER (WHERE b.status = 'Verified / Closed')::integer AS status_verified_closed,
  COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (now() - b.first_seen_at)) / 86400.0) FILTER (WHERE b.status <> 'Verified / Closed'), 1), 0) AS avg_open_age_days,
  COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (now() - COALESCE(b.ready_for_retest_at, b.updated_at))) / 3600.0) FILTER (WHERE b.status = 'Ready for Retest'), 1), 0) AS avg_retest_wait_hours,
  COUNT(*) FILTER (WHERE b.reopen_count > 0)::integer AS reopened_bugs_count,
  COALESCE(SUM(b.reopen_count), 0)::integer AS total_reopens,
  CASE
    WHEN COUNT(*) > 0
      THEN ROUND((COUNT(*) FILTER (WHERE b.reopen_count > 0)::numeric / COUNT(*)::numeric) * 100, 1)
    ELSE 0
  END AS reopen_rate_pct
FROM public.bugs b
GROUP BY b.project_id;

REVOKE ALL ON public.v_test_case_latest_status FROM PUBLIC, anon;
REVOKE ALL ON public.v_weekly_velocity FROM PUBLIC, anon;
REVOKE ALL ON public.v_daily_activity_calendar FROM PUBLIC, anon;
REVOKE ALL ON public.v_qc_engineer_contribution FROM PUBLIC, anon;
REVOKE ALL ON public.v_bug_intelligence FROM PUBLIC, anon;

GRANT SELECT ON public.v_test_case_latest_status TO authenticated;
GRANT SELECT ON public.v_weekly_velocity TO authenticated;
GRANT SELECT ON public.v_daily_activity_calendar TO authenticated;
GRANT SELECT ON public.v_qc_engineer_contribution TO authenticated;
GRANT SELECT ON public.v_bug_intelligence TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Private Storage Bucket & RLS (qc-screenshots)
--    MIME allowlist (PNG/JPEG/WebP), 5 MB limit, short-lived Signed URLs only.
--    Object path convention: <project_id>/<runs|bugs|audits>/<filename>
-- ----------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'qc-screenshots',
  'qc-screenshots',
  false,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "qc_screenshots_select" ON storage.objects;
CREATE POLICY "qc_screenshots_select" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'qc-screenshots'
    AND (
      internal.current_user_role() IN ('admin', 'management')
      OR (
        internal.current_user_role() = 'qc_engineer'
        AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
        AND internal.has_project_access(split_part(name, '/', 1)::uuid)
      )
      OR (
        internal.current_user_role() = 'developer'
        AND internal.developer_can_view_screenshot(name)
      )
    )
  );

DROP POLICY IF EXISTS "qc_screenshots_qc_insert" ON storage.objects;
CREATE POLICY "qc_screenshots_qc_insert" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'qc-screenshots'
    AND internal.is_qc_staff()
    AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
    AND internal.has_project_access(split_part(name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "qc_screenshots_qc_update" ON storage.objects;
CREATE POLICY "qc_screenshots_qc_update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'qc-screenshots'
    AND internal.is_qc_staff()
    AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
    AND internal.has_project_access(split_part(name, '/', 1)::uuid)
  )
  WITH CHECK (
    bucket_id = 'qc-screenshots'
    AND internal.is_qc_staff()
    AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
    AND internal.has_project_access(split_part(name, '/', 1)::uuid)
  );

DROP POLICY IF EXISTS "qc_screenshots_qc_delete" ON storage.objects;
CREATE POLICY "qc_screenshots_qc_delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'qc-screenshots'
    AND internal.is_qc_staff()
    AND split_part(name, '/', 1) ~* '^[0-9a-f-]{36}$'
    AND internal.has_project_access(split_part(name, '/', 1)::uuid)
  );
