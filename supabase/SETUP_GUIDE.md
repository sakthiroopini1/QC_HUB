# Supabase Setup Guide — Multi-Project QC Engineering Hub

Follow these steps once to provision your Supabase project, apply the schema, create role accounts safely, and connect your local uploader CLI and dashboard.

---

## Step 1: Create Your Supabase Project

1. Sign in at [supabase.com](https://supabase.com) and click **New Project**.
2. Choose an organization, enter a project name (e.g., `qc-engineering-hub`), and generate a **strong database password** (20+ random characters stored in your password manager).
3. Wait ~1 minute for PostgreSQL and Auth to finish provisioning.

---

## Step 2: Apply `schema.sql`

1. Open **SQL Editor** in the Supabase Dashboard.
2. Paste the entire contents of `qc-hub/supabase/schema.sql` and click **Run**.
3. Confirm it succeeds with zero errors (`schema.sql` is 100% idempotent and safe to re-run).
4. Run **Database → Advisors** (Security & Performance) in the Supabase Dashboard to verify:
   - RLS is enabled on all 14 `public` tables.
   - Zero `SECURITY DEFINER` views exist (`WITH (security_invoker = true)` is active on all 5 views).
   - No `SECURITY DEFINER` helpers are exposed in `public` (all role/project helpers live in the private `internal` schema; `developer_update_bug` is revoked from `anon`/`PUBLIC`).

---

## Step 3: Harden Auth Settings

1. Go to **Authentication → Providers → Email**:
   - Keep **Email** enabled.
   - Disable **Allow new users to sign up** if you only want admin-provisioned accounts (recommended for internal QC portals).
2. Go to **Authentication → Password Security**:
   - Set **Minimum password length** to at least **12 characters**.
   - Require uppercase, lowercase, numbers, and symbols.
   - Enable **Leaked password protection** (if available on your plan).

---

## Step 4: Provision Role Accounts & Mandatory Password Resets

1. Go to **Authentication → Users → Add User → Create new user** (or **Invite user** so each person sets their own password immediately).
2. If you create accounts with a temporary password, generate a unique 16+ character random password per user and instruct them to open **Change Password** in the QC Hub sidebar immediately upon first login.
3. Map each user's UUID from `auth.users` into `public.user_profiles` using the SQL Editor:

```sql
INSERT INTO public.user_profiles (id, email, full_name, role)
VALUES
  ('<ADMIN_USER_UUID>', 'admin@company.com', 'QC Lead', 'admin'),
  ('<QC_ENG_UUID>', 'qc.engineer@company.com', 'QC Engineer', 'qc_engineer'),
  ('<MGMT_USER_UUID>', 'manager@company.com', 'Engineering Manager', 'management'),
  ('<DEV_USER_UUID>', 'dev@company.com', 'Backend Developer', 'developer')
ON CONFLICT (id) DO UPDATE SET
  full_name = EXCLUDED.full_name,
  role = EXCLUDED.role,
  is_active = true;
```

---

## Step 5: Assign Developers & QC Engineers to Projects

Developers and QC Engineers can only view or mutate projects explicitly assigned to them in `public.project_members` (strict BOLA/IDOR enforcement):

```sql
-- First inspect your project IDs (created automatically on first CLI upload, or insert manually)
SELECT id, slug, name FROM public.projects;

-- Assign developer or QC engineer to specific project(s)
INSERT INTO public.project_members (project_id, user_id)
VALUES
  ('<PROJECT_UUID>', '<DEV_USER_UUID>'),
  ('<PROJECT_UUID>', '<QC_ENG_UUID>')
ON CONFLICT (project_id, user_id) DO NOTHING;
```

---

## Step 6: Configure Environment Variables (Strict Secret Separation)

1. In `qc-hub/`, copy `.env.example` to `.env`:
   - `SUPABASE_URL` — from **Project Settings → API → Project URL**
   - `SUPABASE_ANON_KEY` — from **Project Settings → API → Publishable / anon key**
   - `SUPABASE_SERVICE_ROLE_KEY` — from **Project Settings → API → service_role secret** *(CLI uploader ONLY; never commit, never prefix with `VITE_`)*
   - `QC_USER_EMAIL` — your admin/QC user email so CLI uploads link `executed_by`, `reported_by`, and `logged_by`
2. In `qc-hub/dashboard/`, copy `.env.example` to `.env.local`:
   - `VITE_SUPABASE_URL` — same Project URL
   - `VITE_SUPABASE_ANON_KEY` — same Publishable / anon key
   - **NEVER put `SUPABASE_SERVICE_ROLE_KEY` in `qc-hub/dashboard/` or any `VITE_` variable.**

---

## Step 7: Seed & Verify

From `qc-hub/`:

```bash
npm install
npm run test:classifier
npm run bugs:seed -- --project-dir=../LBSCS
npm run audit:upload -- --project-dir=../LBSCS
npm run qc:upload -- --project-dir=../LBSCS --release="v2.0 Beta" --env="Beta" --build="2.0.0-beta"
npm run dashboard
```
