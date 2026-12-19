'use strict';

const {
  createServiceClient,
  ensureProjectContext,
  parseCliArgs,
  resolveRuntimeContext,
  resolveUserIdByEmail,
  sanitizeLog,
} = require('./config');

function printHelp() {
  console.log(`
Usage: npm run daily:log -- [options]

Options:
  --project-dir=<path>      Target workspace containing qc-project.json (default: cwd)
  --date=<YYYY-MM-DD>       Log date (default: today IST / Asia/Kolkata)
  --summary=<text>          Executive summary of the day
  --new-tests=<int>         Count of new test cases/specs added
  --bugs-logged=<int>       Count of bugs logged
  --bugs-verified=<int>     Count of bugs verified/closed
  --tests-ran=<n>           Number of tests ran
  --projects-worked=<n>     Number of projects worked on
  --spec-files=<n>          Number of test case spec files generated
  --blockers=<text>         Open blockers
  --next-plan=<text>        Next-day plan
  --learning=<text>         Key learnings from today
  --off-chat=<json|csv>     Off-chat tasks JSON array or semicolon-separated strings
  --projects=<slugs>        Comma-separated project slugs touched
  --status=<Draft|Published> Log status (default: Published)
  --dry-run                 Preview payload without writing to Supabase
  --help                    Show this help message
`);
}

function parseOffChatTasks(raw) {
  if (!raw) return [];
  if (typeof raw === 'string' && raw.trim().startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return String(raw)
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((description) => ({ description, addedAt: new Date().toISOString() }));
}

function getTodayIstDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const { projectConfig, runtimeMeta } = resolveRuntimeContext(cliArgs);
  const logDate = cliArgs.date || getTodayIstDate();
  const offChatTasks = parseOffChatTasks(cliArgs['off-chat']);

  const payloadPreview = {
    log_date: logDate,
    status: cliArgs.status === 'Draft' ? 'Draft' : 'Published',
    staging_url: runtimeMeta.stagingUrl,
    git_branch: runtimeMeta.gitBranch,
    build_version: runtimeMeta.buildVersion,
    summary: cliArgs.summary || '',
    off_chat_tasks: offChatTasks,
    new_tests_added_count: Math.max(0, Number.parseInt(cliArgs['new-tests'] || '0', 10) || 0),
    bugs_logged_count: Math.max(0, Number.parseInt(cliArgs['bugs-logged'] || '0', 10) || 0),
    bugs_verified_count: Math.max(0, Number.parseInt(cliArgs['bugs-verified'] || '0', 10) || 0),
    tests_ran_count:
      cliArgs['tests-ran'] !== undefined
        ? Math.max(0, Number.parseInt(cliArgs['tests-ran'], 10) || 0)
        : undefined,
    projects_worked_count:
      cliArgs['projects-worked'] !== undefined
        ? Math.max(0, Number.parseInt(cliArgs['projects-worked'], 10) || 0)
        : undefined,
    spec_files_generated_count:
      cliArgs['spec-files'] !== undefined
        ? Math.max(0, Number.parseInt(cliArgs['spec-files'], 10) || 0)
        : undefined,
    blockers: cliArgs.blockers || '',
    next_day_plan: cliArgs['next-plan'] || '',
    learning: cliArgs.learning || '',
  };

  if (cliArgs['dry-run']) {
    console.log('[DRY RUN] Daily Work Log payload:', JSON.stringify(payloadPreview, null, 2));
    return;
  }

  const supabase = createServiceClient();
  const loggedBy = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);
  if (!loggedBy) {
    throw new Error(
      `QC_USER_EMAIL (${process.env.QC_USER_EMAIL || 'unset'}) did not match a row in public.user_profiles.`
    );
  }

  const { project } = await ensureProjectContext(supabase, projectConfig, runtimeMeta);
  const slugList = cliArgs.projects
    ? cliArgs.projects.split(',').map((s) => s.trim()).filter(Boolean)
    : [project.slug];

  const { data: touchedRows } = await supabase
    .from('projects')
    .select('id')
    .in('slug', slugList);

  const projectsTouched = Array.from(
    new Set([project.id, ...(touchedRows || []).map((r) => r.id)])
  );

  // Auto-capture tests_ran_count from test_runs on logDate (IST window) when omitted
  let testsRanCount = payloadPreview.tests_ran_count;
  if (testsRanCount === undefined) {
    const startUtc = new Date(`${logDate}T00:00:00+05:30`).toISOString();
    const endUtc = new Date(new Date(`${logDate}T00:00:00+05:30`).getTime() + 86400000).toISOString();
    const { data: dayRuns } = await supabase
      .from('test_runs')
      .select('total_tests')
      .gte('executed_at', startUtc)
      .lt('executed_at', endUtc);
    testsRanCount = (dayRuns || []).reduce((sum, r) => sum + (Number(r.total_tests) || 0), 0);
  }

  const { data: existingDayLog } = await supabase
    .from('daily_work_logs')
    .select('off_chat_tasks, projects_touched')
    .eq('log_date', logDate)
    .eq('logged_by', loggedBy)
    .maybeSingle();

  const existingOffChat = Array.isArray(existingDayLog?.off_chat_tasks)
    ? existingDayLog.off_chat_tasks
    : [];
  const mergedOffChat = [...existingOffChat];
  for (const incoming of offChatTasks) {
    const incomingDesc = String(incoming?.description || incoming || '').trim().toLowerCase();
    const incomingTaskId = incoming?.task_id || null;
    const isDup = mergedOffChat.some((prev) => {
      if (incomingTaskId && prev?.task_id === incomingTaskId) return true;
      const prevDesc = String(prev?.description || prev || '').trim().toLowerCase();
      return Boolean(incomingDesc) && prevDesc === incomingDesc;
    });
    if (!isDup) mergedOffChat.push(incoming);
  }

  const existingTouched = Array.isArray(existingDayLog?.projects_touched)
    ? existingDayLog.projects_touched
    : [];
  const mergedProjectsTouched = Array.from(new Set([...existingTouched, ...projectsTouched]));

  const projectsWorkedCount =
    payloadPreview.projects_worked_count !== undefined
      ? payloadPreview.projects_worked_count
      : mergedProjectsTouched.length;

  const upsertPayload = {
    ...payloadPreview,
    off_chat_tasks: mergedOffChat,
    tests_ran_count: testsRanCount,
    projects_worked_count: projectsWorkedCount,
    project_id: project.id,
    projects_touched: mergedProjectsTouched,
    logged_by: loggedBy,
  };
  if (upsertPayload.spec_files_generated_count === undefined) {
    delete upsertPayload.spec_files_generated_count;
  }

  const { data, error } = await supabase
    .from('daily_work_logs')
    .upsert(upsertPayload, { onConflict: 'log_date,logged_by' })
    .select('id, log_date, status')
    .single();

  if (error) throw new Error(`Failed to upsert daily_work_logs: ${error.message}`);
  console.log(`Saved daily work log ${data.id} for ${data.log_date} (${data.status}).`);
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
