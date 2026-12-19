'use strict';

const {
  createServiceClient,
  parseCliArgs,
  resolveRuntimeContext,
  resolveUserIdByEmail,
  sanitizeLog,
} = require('./config');

function printHelp() {
  console.log(`
Usage: npm run daily:brief -- [options]

Options:
  --project-dir=<path>   Target workspace containing qc-project.json (default: cwd)
  --json                 Output raw JSON instead of formatted briefing
  --help                 Show this help message
`);
}

async function main() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const { projectConfig } = resolveRuntimeContext(cliArgs);
  const supabase = createServiceClient();

  const { data: project } = await supabase
    .from('projects')
    .select('id, name, slug')
    .eq('slug', projectConfig.projectSlug)
    .maybeSingle();

  const projectId = project?.id || null;

  let retestQuery = supabase
    .from('bugs')
    .select('id, bug_key, title, severity, build_version, staging_url, updated_at')
    .eq('status', 'Ready for Retest')
    .order('updated_at', { ascending: false })
    .limit(20);
  if (projectId) retestQuery = retestQuery.eq('project_id', projectId);

  let newBugQuery = supabase
    .from('test_results')
    .select('id, test_code, title, is_regression, executed_at')
    .eq('failure_classification', 'New Bug')
    .order('executed_at', { ascending: false })
    .limit(15);
  if (projectId) newBugQuery = newBugQuery.eq('project_id', projectId);

  const logQuery = supabase
    .from('daily_work_logs')
    .select('log_date, summary, blockers, next_day_plan')
    .order('log_date', { ascending: false })
    .limit(1)
    .maybeSingle();

  const ownerUserId = await resolveUserIdByEmail(supabase, process.env.QC_USER_EMAIL);

  const draftsPromise = ownerUserId
    ? supabase
        .from('task_drafts')
        .select('id, source_space_name, sender_name, suggested_title, source_sent_at')
        .eq('owner_user_id', ownerUserId)
        .eq('status', 'draft')
        .order('source_sent_at', { ascending: false })
        .limit(20)
        .then((r) => (r.error ? [] : r.data || []))
        .catch(() => [])
    : Promise.resolve([]);

  const openTasksPromise = ownerUserId
    ? supabase
        .from('qc_tasks')
        .select('id, title, priority, status, source_space_name, logged_to_daily_log_date')
        .eq('owner_user_id', ownerUserId)
        .in('status', ['To Do', 'In Progress'])
        .order('created_at', { ascending: false })
        .limit(20)
        .then((r) => (r.error ? [] : r.data || []))
        .catch(() => [])
    : Promise.resolve([]);

  const [{ data: retestBugs }, { data: newBugResults }, { data: lastLog }, pendingDrafts, activeTasks] =
    await Promise.all([retestQuery, newBugQuery, logQuery, draftsPromise, openTasksPromise]);

  const payload = {
    project: projectConfig.projectName,
    readyForRetest: retestBugs || [],
    recentNewBugFailures: newBugResults || [],
    lastDailyLog: lastLog || null,
    pendingTaskDrafts: pendingDrafts,
    activeQcTasks: activeTasks,
  };

  if (cliArgs.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(`\n=== Morning QC Briefing: ${projectConfig.projectName} ===`);
  console.log(`\n1. Ready for Retest (${payload.readyForRetest.length}):`);
  for (const b of payload.readyForRetest) {
    console.log(`   - [${b.severity}] ${b.bug_key}: ${b.title} (build: ${b.build_version || 'n/a'})`);
  }
  console.log(`\n2. Recent 'New Bug' Test Failures (${payload.recentNewBugFailures.length}):`);
  for (const r of payload.recentNewBugFailures) {
    console.log(`   - ${r.test_code}: ${r.title}${r.is_regression ? ' [REGRESSION]' : ''}`);
  }
  console.log('\n3. Previous Day Plan & Blockers:');
  if (lastLog) {
    console.log(`   Date: ${lastLog.log_date}`);
    console.log(`   Blockers: ${lastLog.blockers || 'None'}`);
    console.log(`   Next-Day Plan: ${lastLog.next_day_plan || 'None'}`);
  } else {
    console.log('   No previous daily work logs recorded yet.');
  }
  console.log(`\n4. Pending Chat Task Drafts (${payload.pendingTaskDrafts.length}):`);
  if (payload.pendingTaskDrafts.length === 0) {
    console.log('   None pending.');
  } else {
    payload.pendingTaskDrafts.forEach((d, idx) => {
      console.log(`   #${idx + 1} (${d.source_space_name || 'Chat'}) ${d.suggested_title} — from ${d.sender_name || 'Member'}`);
    });
  }
  console.log(`\n5. Active QC Tasks (${payload.activeQcTasks.length}):`);
  if (payload.activeQcTasks.length === 0) {
    console.log('   No open tasks.');
  } else {
    payload.activeQcTasks.forEach((t, idx) => {
      console.log(`   #${idx + 1} [${t.status} · ${t.priority}] ${t.title}`);
    });
  }
  console.log('');
}

main().catch((err) => {
  console.error(sanitizeLog(err?.message || err));
  process.exit(1);
});
