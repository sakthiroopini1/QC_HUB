-- Allow 'On Hold / Waiting for Data' status on public.qc_tasks (idempotent)
DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.qc_tasks'::regclass
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.qc_tasks DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.qc_tasks
    ADD CONSTRAINT qc_tasks_status_check
    CHECK (status IN ('To Do', 'In Progress', 'On Hold / Waiting for Data', 'Done'));
END $$;

NOTIFY pgrst, 'reload schema';
