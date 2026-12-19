# Work Google Workspace Chat → QC Hub Drafts Setup Guide

This guide connects your **work Google Workspace Chat Spaces** to `qc-hub`'s private **Tasks & Drafts** inbox using a 100% local Node.js CLI (`npm run chat:sync`) with zero third-party cloud tools and zero external AI calls.

---

## 1. Run the Supabase SQL Migration

1. Open your **Supabase Dashboard → SQL Editor**.
2. Paste and run `qc-hub/supabase/migrations/20261219_chat_task_drafts_and_qc_tasks.sql`.
3. Verify the query succeeds (it is 100% idempotent and safe to re-run). It creates:
   - `public.task_drafts` (deduplicated permanently via `UNIQUE (owner_user_id, source_message_id)`)
   - `public.qc_tasks` (`To Do` / `In Progress` / `Done`)
   - `public.chat_sync_state` (per-Space sync watermarks)
   - Strict owner-scoped RLS policies (**zero** `management` or `developer` visibility)
   - Atomic RPCs: `public.promote_task_draft` and `public.complete_qc_task`

---

## 2. Create an Internal Work GCP OAuth Client (One-Time, ~3 Minutes)

Sign in with your **work Google Workspace account**:

1. **Create a GCP Project:**
   - Open `https://console.cloud.google.com/projectcreate`
   - Name it e.g. `qc-hub-chat-sync` under your work organization and click **Create**.
2. **Enable the Google Chat API:**
   - Open `https://console.cloud.google.com/apis/library/chat.googleapis.com` (make sure your new project is selected).
   - Click **Enable**.
3. **Configure OAuth Consent Screen (Internal):**
   - Go to **APIs & Services → OAuth consent screen** (or **Google Auth Platform → Branding / Audience**).
   - Choose **Internal** *(stays strictly inside your work Workspace org — no Google public app verification needed)*.
   - Fill in App Name (`QC Hub Local Sync`) and your work support email.
   - Add read-only scopes:
     - `https://www.googleapis.com/auth/chat.spaces.readonly`
     - `https://www.googleapis.com/auth/chat.messages.readonly`
     - `openid`, `email`, `profile`
4. **Create Desktop OAuth Credentials:**
   - Go to **APIs & Services → Credentials → + Create Credentials → OAuth client ID**.
   - Application type: **Desktop app**.
   - Name: `QC Hub Local CLI`.
   - Copy the generated **Client ID** and **Client Secret**.

---

## 3. Configure Isolated Local Credentials

> **Security Rule:** Keep work Google credentials strictly in `qc-hub/.env.gchat` and `qc-hub/.secrets/gchat-token.json` (both gitignored). Never place them in `qc-hub/dashboard/.env` or prefix them with `VITE_`.

From `qc-hub/`:

```powershell
Copy-Item .env.gchat.example .env.gchat
```

Edit `qc-hub/.env.gchat`:
- Paste `GCHAT_CLIENT_ID` and `GCHAT_CLIENT_SECRET`.
- Set `GCHAT_ALLOWED_SPACES` to the comma-separated Space display names or Space IDs (`spaces/XXXX`) you want to scan — all other Spaces are ignored.
- Optionally customize `GCHAT_PROJECT_HINTS` (Space/keyword → `qc-hub` project slug mapping).

---

## 4. Sign In & Run Your First Dry-Run Sync

From `qc-hub/`:

```powershell
# One-time OAuth sign-in (open the printed URL in your WORK Google browser profile)
npm run chat:auth

# Preview detected @mention task candidates without writing to Supabase
npm run chat:sync -- --dry-run

# Stage new drafts into Supabase (deduplicated automatically)
npm run chat:sync
```

---

## 5. Daily Usage

- **Dashboard UI:** Open `qc-hub` and click **Tasks & Drafts** in the sidebar (visible strictly to `qc_engineer` and `admin`):
  - Edit a draft's title/project/priority and click **Add to task list**, or click **Discard** (permanently suppresses re-import).
  - Track active work (`To Do` → `In Progress` → `Done`). Clicking **Done** automatically appends the task to today's Daily Work Log under **Off-Chat Tasks & Ad-Hoc Verifications** and stamps a `Logged to Daily Log (<date>)` pill.
- **CLI / `daily-qc-bookend`:**
  - Saying **`"good morning buddy"`** or **`"wrap up for the day"`** automatically runs `npm run chat:sync` (when `.env.gchat` is present) and lets you review drafts directly in chat (`npm run chat:drafts -- --list`, `--add=1`, `--discard=2`, `--done=1`).

---

## 6. Mon–Sat 4x Daily Schedule (Windows Task Scheduler)

To sync work Google Chat `@mention` drafts automatically without running anything on Sundays:

1. Press **`Win + R`**, type `taskschd.msc`, and press **Enter**.
2. Click **Create Task…** in the right-hand Actions pane.
3. **General tab:**
   - Name: `QC Hub Chat Draft Sync`
   - Select **Run only when user is logged on** (or with your local user account).
4. **Triggers tab:** Create a **Weekly** trigger:
   - Check **Monday, Tuesday, Wednesday, Thursday, Friday, Saturday** *(leave **Sunday** unchecked)*.
   - Start at **`09:00:00`**.
   - Under *Advanced settings*, check **Repeat task every:** **`4 hours`** for a duration of **`12 hours`** (fires at **09:00, 13:00, 17:00, 21:00** IST Mon–Sat).
   - Check **Enabled**.
5. **Actions tab:** Click **New…**:
   - Action: **Start a program**
   - Program/script: `npm.cmd`
   - Add arguments: `run chat:sync`
   - Start in: `C:\Users\varsh\Documents\QC\qc-hub`
6. **Settings tab:**
   - Check **Run task as soon as possible after a scheduled start is missed** (so if your laptop wakes up late on Monday morning, it immediately catches up).
   - *(On Mondays, `sync-chat-drafts.js` automatically applies a **36-hour lookback** unless `--since-hours` is explicitly passed; duplicates and discarded drafts are skipped via `ignoreDuplicates: true`.)*
7. Click **OK** to save. Right-click the task → **Run** once to verify it exits with code `0`.
