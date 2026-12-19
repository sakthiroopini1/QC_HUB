'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createClient } = require('@supabase/supabase-js');

const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
]);

/**
 * Redacts secrets, tokens, passwords, and signed URL query parameters from log strings.
 * @param {unknown} input
 * @returns {string}
 */
function sanitizeLog(input) {
  const str = typeof input === 'string' ? input : String(input ?? '');
  return str
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
    .replace(/(token=|apikey=|password=|secret=|service_role=)[^\s&"']+/gi, '$1[REDACTED]')
    .replace(/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, '[REDACTED_JWT]');
}

function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eqIdx = raw.indexOf('=');
    if (eqIdx === -1) {
      args[raw.slice(2)] = true;
    } else {
      const key = raw.slice(2, eqIdx);
      const val = raw.slice(eqIdx + 1).replace(/^["']|["']$/g, '');
      args[key] = val;
    }
  }
  return args;
}

function loadEnvFiles(projectDir) {
  const dotenv = require('dotenv');
  const candidates = [
    path.resolve(__dirname, '..', '.env'),
    path.resolve(__dirname, '..', '.env.local'),
    path.resolve(projectDir, '.env'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }
}

function resolveProjectDir(cliArgs) {
  const raw = cliArgs['project-dir'] || process.env.QC_PROJECT_DIR || process.cwd();
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Project directory does not exist: ${resolved}`);
  }
  return resolved;
}

function loadProjectConfig(projectDir) {
  const configPath = path.join(projectDir, 'qc-project.json');
  if (!fs.existsSync(configPath)) {
    throw new Error(
      `qc-project.json not found in ${projectDir}. Pass --project-dir=<path> to a folder containing qc-project.json.`
    );
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (!parsed.projectSlug || !parsed.projectName) {
    throw new Error(`Invalid qc-project.json in ${projectDir}: projectSlug and projectName are required.`);
  }
  return parsed;
}

function detectGitBranch(projectDir, fallback = 'local') {
  try {
    const out = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: projectDir,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    const branch = out.toString('utf8').trim();
    return branch || fallback;
  } catch {
    return fallback;
  }
}

function createServiceClient() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error(
      'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. Copy qc-hub/.env.example to qc-hub/.env and configure both.'
    );
  }
  return createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function slugify(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function chunkArray(items, size = 200) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function resolveUserIdByEmail(supabase, email) {
  if (!email) return null;
  const { data, error } = await supabase
    .from('user_profiles')
    .select('id')
    .eq('email', email.trim().toLowerCase())
    .maybeSingle();
  if (error) return null;
  return data?.id || null;
}

async function ensureProjectContext(supabase, projectConfig, runtimeMeta) {
  const { data: project, error: projErr } = await supabase
    .from('projects')
    .upsert(
      {
        slug: projectConfig.projectSlug,
        name: projectConfig.projectName,
        description: projectConfig.description || '',
        default_environment: runtimeMeta.environment,
        default_staging_url: runtimeMeta.stagingUrl,
      },
      { onConflict: 'slug' }
    )
    .select('id, slug, name')
    .single();

  if (projErr) throw new Error(`Failed to upsert project: ${projErr.message}`);

  // Deduplicate modules by slug/name before batch upserting
  const moduleEntries = new Map();
  if (projectConfig.modules && typeof projectConfig.modules === 'object') {
    for (const [rawKey, rawName] of Object.entries(projectConfig.modules)) {
      const modName = String(rawName || rawKey).trim();
      const modSlug = slugify(modName) || slugify(rawKey);
      if (!moduleEntries.has(modSlug)) {
        moduleEntries.set(modSlug, {
          project_id: project.id,
          slug: modSlug,
          name: modName,
        });
      }
    }
  }

  const moduleMap = new Map();
  if (moduleEntries.size > 0) {
    const { data: upsertedMods, error: modErr } = await supabase
      .from('modules')
      .upsert(Array.from(moduleEntries.values()), { onConflict: 'project_id,slug' })
      .select('id, slug, name');

    if (modErr) throw new Error(`Failed to upsert modules: ${modErr.message}`);
    for (const m of upsertedMods || []) {
      moduleMap.set(m.slug, m.id);
      moduleMap.set(m.name.toLowerCase(), m.id);
    }
  }

  // Also map raw keys from qc-project.json (e.g. 'purchase-readonly' -> Purchase module id)
  if (projectConfig.modules && typeof projectConfig.modules === 'object') {
    for (const [rawKey, rawName] of Object.entries(projectConfig.modules)) {
      const modSlug = slugify(String(rawName || rawKey));
      const id = moduleMap.get(modSlug);
      if (id) moduleMap.set(rawKey.toLowerCase(), id);
    }
  }

  const { data: release, error: relErr } = await supabase
    .from('releases')
    .upsert(
      {
        project_id: project.id,
        name: runtimeMeta.releaseName,
        environment: runtimeMeta.environment,
        build_version: runtimeMeta.buildVersion,
        git_branch: runtimeMeta.gitBranch,
        staging_url: runtimeMeta.stagingUrl,
      },
      { onConflict: 'project_id,name,environment' }
    )
    .select('id, name, environment')
    .single();

  if (relErr) throw new Error(`Failed to upsert release: ${relErr.message}`);

  return { project, moduleMap, release };
}

/**
 * Validates and uploads screenshot files to private `qc-screenshots` bucket
 * with bounded concurrency (default 4).
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {string} projectId
 * @param {Array<{ localPath: string, storageSubPath: string }>} items
 * @param {number} concurrency
 * @returns {Promise<Map<string, string>>} Map of localPath -> storage object path
 */
async function uploadScreenshotsBounded(supabase, projectId, items, concurrency = 4) {
  const uploaded = new Map();
  const unique = [];
  const seen = new Set();

  for (const item of items) {
    if (!item?.localPath || seen.has(item.localPath)) continue;
    seen.add(item.localPath);
    if (!fs.existsSync(item.localPath)) continue;

    const ext = path.extname(item.localPath).toLowerCase();
    const mimeType = ALLOWED_IMAGE_MIME.get(ext);
    if (!mimeType) continue;

    const stat = fs.statSync(item.localPath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SCREENSHOT_BYTES) continue;

    unique.push({ ...item, mimeType });
  }

  let cursor = 0;
  let failedCount = 0;
  async function worker() {
    while (cursor < unique.length) {
      const idx = cursor;
      cursor += 1;
      const item = unique[idx];
      const objectPath = `${projectId}/${item.storageSubPath.replace(/^\/+/, '')}`;
      try {
        const buffer = fs.readFileSync(item.localPath);
        const { error } = await supabase.storage.from('qc-screenshots').upload(objectPath, buffer, {
          contentType: item.mimeType,
          upsert: true,
        });
        if (error) {
          failedCount += 1;
          console.warn(
            sanitizeLog(`Warning: Failed to upload screenshot (${path.basename(item.localPath)}): ${error.message}`)
          );
        } else {
          uploaded.set(item.localPath, objectPath);
        }
      } catch (err) {
        failedCount += 1;
        console.warn(
          sanitizeLog(`Warning: Failed to read/upload screenshot (${path.basename(item.localPath)}): ${err?.message || err}`)
        );
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, unique.length) }, () => worker());
  await Promise.all(workers);
  uploaded.failedCount = failedCount;
  return uploaded;
}

function resolveRuntimeContext(cliArgs = parseCliArgs()) {
  const projectDir = resolveProjectDir(cliArgs);
  loadEnvFiles(projectDir);
  const projectConfig = loadProjectConfig(projectDir);

  const environment = cliArgs.env || projectConfig.defaultEnvironment || 'Beta';
  const releaseName = cliArgs.release || projectConfig.defaultRelease || 'v1.0';
  const buildVersion = cliArgs.build || process.env.BUILD_VERSION || projectConfig.defaultBuildVersion || '1.0.0';
  const stagingUrl = cliArgs.url || projectConfig.defaultStagingUrl || '';
  const gitBranch = cliArgs.branch || detectGitBranch(projectDir, projectConfig.defaultGitBranch || 'local');

  return {
    cliArgs,
    projectDir,
    projectConfig,
    runtimeMeta: {
      environment,
      releaseName,
      buildVersion,
      stagingUrl,
      gitBranch,
    },
  };
}

module.exports = {
  ALLOWED_IMAGE_MIME,
  MAX_SCREENSHOT_BYTES,
  chunkArray,
  createServiceClient,
  detectGitBranch,
  ensureProjectContext,
  parseCliArgs,
  resolveRuntimeContext,
  resolveUserIdByEmail,
  sanitizeLog,
  slugify,
  uploadScreenshotsBounded,
};
