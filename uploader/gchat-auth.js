'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const dotenv = require('dotenv');
const { parseCliArgs, sanitizeLog } = require('./config');

const HUB_ROOT = path.resolve(__dirname, '..');
const DEFAULT_GCHAT_ENV_PATH = path.join(HUB_ROOT, '.env.gchat');
const DEFAULT_TOKEN_REL_PATH = '.secrets/gchat-token.json';

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo';

const GCHAT_SCOPES = [
  'https://www.googleapis.com/auth/chat.spaces.readonly',
  'https://www.googleapis.com/auth/chat.messages.readonly',
  'openid',
  'email',
  'profile',
];

function loadGchatEnv() {
  if (!fs.existsSync(DEFAULT_GCHAT_ENV_PATH)) {
    return { exists: false, envPath: DEFAULT_GCHAT_ENV_PATH };
  }
  const parsed = dotenv.parse(fs.readFileSync(DEFAULT_GCHAT_ENV_PATH, 'utf8'));
  for (const [k, v] of Object.entries(parsed)) {
    if (process.env[k] === undefined) {
      process.env[k] = v;
    }
  }
  return { exists: true, envPath: DEFAULT_GCHAT_ENV_PATH };
}

function getTokenFilePath() {
  const rel = (process.env.GCHAT_TOKEN_PATH || DEFAULT_TOKEN_REL_PATH).trim();
  return path.isAbsolute(rel) ? rel : path.resolve(HUB_ROOT, rel);
}

function readTokenStore() {
  const tokenPath = getTokenFilePath();
  if (!fs.existsSync(tokenPath)) return null;
  return JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
}

function writeTokenStore(data) {
  const tokenPath = getTokenFilePath();
  const dir = path.dirname(tokenPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tokenPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return tokenPath;
}

function base64UrlEncode(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeJwtPayload(jwt) {
  if (!jwt || typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(normalized, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

async function fetchUserIdentity(accessToken, idToken) {
  const claims = decodeJwtPayload(idToken);
  let sub = claims?.sub || '';
  let email = claims?.email || '';
  let name = claims?.name || '';

  if (!sub || !email) {
    const res = await fetch(GOOGLE_USERINFO_ENDPOINT, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const info = await res.json();
      sub = sub || info.sub || '';
      email = email || info.email || '';
      name = name || info.name || '';
    }
  }

  const overrideUserName = (process.env.GCHAT_SELF_USER_NAME || '').trim();
  const selfUserName = overrideUserName || (sub ? `users/${sub}` : '');

  return { selfUserName, userEmail: email, userName: name };
}

async function getValidAccessToken() {
  const envInfo = loadGchatEnv();
  if (!envInfo.exists) {
    throw new Error(
      `Missing ${envInfo.envPath}. Copy qc-hub/.env.gchat.example to qc-hub/.env.gchat and run "npm run chat:auth".`
    );
  }

  const clientId = (process.env.GCHAT_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GCHAT_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('GCHAT_CLIENT_ID and GCHAT_CLIENT_SECRET must be configured in qc-hub/.env.gchat.');
  }

  const store = readTokenStore();
  if (!store || !store.refresh_token) {
    throw new Error(
      `No saved Google Chat OAuth token found at ${getTokenFilePath()}. Run "npm run chat:auth" first.`
    );
  }

  const nowMs = Date.now();
  const expiresAtMs = store.expires_at ? Date.parse(store.expires_at) : 0;
  const overrideUserName = (process.env.GCHAT_SELF_USER_NAME || '').trim();

  if (store.access_token && Number.isFinite(expiresAtMs) && expiresAtMs - nowMs > 120_000) {
    return {
      accessToken: store.access_token,
      selfUserName: overrideUserName || store.self_user_name || '',
      userEmail: store.user_email || '',
      userName: store.user_name || '',
    };
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: store.refresh_token,
    grant_type: 'refresh_token',
  });

  const res = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok || !payload.access_token) {
    throw new Error(
      `Google OAuth token refresh failed (${res.status}): ${payload.error_description || payload.error || 'Please re-run npm run chat:auth.'}`
    );
  }

  const nextExpiresAt = new Date(Date.now() + Number(payload.expires_in || 3600) * 1000).toISOString();
  let selfUserName = overrideUserName || store.self_user_name || '';
  let userEmail = store.user_email || '';
  let userName = store.user_name || '';

  if (!selfUserName) {
    const identity = await fetchUserIdentity(payload.access_token, payload.id_token);
    selfUserName = identity.selfUserName;
    userEmail = identity.userEmail || userEmail;
    userName = identity.userName || userName;
  }

  const updated = {
    ...store,
    access_token: payload.access_token,
    expires_at: nextExpiresAt,
    scope: payload.scope || store.scope,
    self_user_name: selfUserName,
    user_email: userEmail,
    user_name: userName,
    updated_at: new Date().toISOString(),
  };
  writeTokenStore(updated);

  return {
    accessToken: updated.access_token,
    selfUserName,
    userEmail,
    userName,
  };
}

function printHelp() {
  console.log(`
Usage: npm run chat:auth -- [options]

Starts a one-time local OAuth 2.0 loopback flow for your work Google Workspace
account using qc-hub/.env.gchat and saves tokens to qc-hub/.secrets/gchat-token.json.

Options:
  --timeout=<sec>   Callback wait timeout in seconds (default: 300)
  --help            Show this help message
`);
}

async function runInteractiveAuth() {
  const cliArgs = parseCliArgs();
  if (cliArgs.help) {
    printHelp();
    return;
  }

  const envInfo = loadGchatEnv();
  if (!envInfo.exists) {
    throw new Error(
      `Missing ${envInfo.envPath}. Copy qc-hub/.env.gchat.example to qc-hub/.env.gchat and add your work GCP OAuth Desktop Client ID & Secret.`
    );
  }

  const clientId = (process.env.GCHAT_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GCHAT_CLIENT_SECRET || '').trim();
  if (!clientId || !clientSecret || clientId.includes('your-desktop-client-id')) {
    throw new Error('Please set valid GCHAT_CLIENT_ID and GCHAT_CLIENT_SECRET in qc-hub/.env.gchat.');
  }

  const timeoutSec = Math.max(30, Number.parseInt(cliArgs.timeout || '300', 10) || 300);
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());
  const state = base64UrlEncode(crypto.randomBytes(24));

  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;

  const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', GCHAT_SCOPES.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  console.log('\n=== Work Google Workspace Chat OAuth Setup ===');
  console.log('Open this URL in your WORK Google Workspace browser profile and approve read-only Chat access:\n');
  console.log(authUrl.toString());
  console.log(`\nWaiting up to ${timeoutSec}s for Google OAuth callback on ${redirectUri}...\n`);

  const authCode = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.close();
      reject(new Error(`Timed out after ${timeoutSec}s waiting for OAuth callback.`));
    }, timeoutSec * 1000);

    server.on('request', (req, res) => {
      try {
        const reqUrl = new URL(req.url, redirectUri);
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not found');
          return;
        }

        const returnedState = reqUrl.searchParams.get('state');
        const errorParam = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');

        if (errorParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Google sign-in was cancelled or denied.</h2><p>You can close this tab.</p>');
          clearTimeout(timer);
          server.close();
          reject(new Error(`Google OAuth returned error: ${errorParam}`));
          return;
        }

        if (!code || returnedState !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Invalid OAuth callback state.</h2><p>Please retry <code>npm run chat:auth</code>.</p>');
          clearTimeout(timer);
          server.close();
          reject(new Error('Invalid OAuth callback code or state mismatch.'));
          return;
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<h2>QC Hub connected to Google Workspace Chat.</h2><p>You can close this tab and return to your terminal.</p>'
        );
        clearTimeout(timer);
        server.close();
        resolve(code);
      } catch (err) {
        clearTimeout(timer);
        server.close();
        reject(err);
      }
    });
  });

  const tokenBody = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    code: authCode,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });

  const tokenRes = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: tokenBody.toString(),
  });

  const tokenPayload = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenPayload.access_token) {
    throw new Error(
      `Failed to exchange OAuth code (${tokenRes.status}): ${tokenPayload.error_description || tokenPayload.error || 'Unknown error'}`
    );
  }

  if (!tokenPayload.refresh_token) {
    throw new Error(
      'Google did not return a refresh_token. Revoke prior app access at myaccount.google.com/permissions and re-run npm run chat:auth.'
    );
  }

  const identity = await fetchUserIdentity(tokenPayload.access_token, tokenPayload.id_token);
  const expiresAt = new Date(Date.now() + Number(tokenPayload.expires_in || 3600) * 1000).toISOString();

  const savedPath = writeTokenStore({
    access_token: tokenPayload.access_token,
    refresh_token: tokenPayload.refresh_token,
    expires_at: expiresAt,
    scope: tokenPayload.scope || GCHAT_SCOPES.join(' '),
    self_user_name: identity.selfUserName,
    user_email: identity.userEmail,
    user_name: identity.userName,
    updated_at: new Date().toISOString(),
  });

  console.log(`Saved work Google Chat credentials to ${savedPath}`);
  console.log(`Signed in as: ${identity.userEmail || 'unknown'} (${identity.selfUserName || 'id unresolved'})`);
  console.log('Next step: run "npm run chat:sync -- --dry-run" to preview detected task drafts.\n');
}

if (require.main === module) {
  runInteractiveAuth().catch((err) => {
    console.error(sanitizeLog(err?.message || err));
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_GCHAT_ENV_PATH,
  getTokenFilePath,
  getValidAccessToken,
  loadGchatEnv,
  readTokenStore,
};
