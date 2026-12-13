import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_KEY = 'wallet-app';
const CONTROL_ORIGIN = 'https://fourteen-wallet-api-recovery-609906b2706c.herokuapp.com';
const HEROKU_RECOVERY_APP = 'fourteen-wallet-api-recovery';
const TRUSTED_REF = 'refs/heads/main';
const DEFAULT_BRANCH = 'main';
const FULL_SHA = /^[0-9a-f]{40}$/;
const DEFAULT_AUDIENCE = process.env.OPS_GITHUB_OIDC_AUDIENCE || '4teen-ops-runner';

function log(step, payload = {}) {
  process.stdout.write('[ops-remote-runner] ' + step + ' ' + JSON.stringify(payload) + '\n');
}

function getEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error('Missing required env: ' + name);
  return value;
}

function run(command, args, options = {}) {
  const childEnv = { ...process.env };
  delete childEnv.WALLET_RECOVERY_HEROKU_API_KEY;
  delete childEnv.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  const result = spawnSync(command, args, {
    cwd: options.cwd || process.cwd(),
    encoding: 'utf8',
    env: { ...childEnv, ...options.env }
  });

  // Never propagate tool output from the provider-authenticated subprocess.
  if (result.status !== 0) throw new Error(options.failure || (command + ' command failed: ' + args[0]));
  return (result.stdout || '').trim();
}

async function readJson(response) {
  return response.json().catch(() => null);
}

async function fetchGithubOidcToken() {
  const url = new URL(getEnv('ACTIONS_ID_TOKEN_REQUEST_URL'));
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('GitHub Actions OIDC endpoint must use HTTPS');
  }
  url.searchParams.set('audience', DEFAULT_AUDIENCE);
  const response = await fetch(url, {
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + getEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN') }
  });
  const payload = await readJson(response);
  if (!response.ok || !payload?.value) {
    throw new Error('Could not obtain GitHub Actions OIDC token (' + response.status + ')');
  }
  return payload.value;
}

export async function requestControl(pathname, init = {}, { getToken = fetchGithubOidcToken, fetchImpl = fetch } = {}) {
  const url = new URL(pathname, CONTROL_ORIGIN);
  if (url.origin !== CONTROL_ORIGIN || !url.pathname.startsWith('/ops/') || url.username || url.password) {
    throw new Error('Control request must use the pinned HTTPS API');
  }
  const headers = new Headers(init.headers);
  headers.set('Authorization', 'Bearer ' + await getToken());
  const response = await fetchImpl(url.href, { ...init, headers, redirect: 'error' });
  const payload = await readJson(response);
  if (!response.ok || payload?.ok !== true) {
    throw new Error('Control plane request rejected (' + response.status + ')');
  }
  return payload;
}

function postControl(pathname, body) {
  return requestControl(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

export function readRunnerSelection(env = process.env) {
  if (env.GITHUB_REF !== TRUSTED_REF) throw new Error('Runner must execute from trusted main');
  const actionType = env.OPS_RUNNER_ACTION;
  if (actionType === 'publish') return { actionType, requestId: null };
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || !['deploy', 'restart'].includes(actionType)) {
    throw new Error('Production operations require manual workflow dispatch');
  }

  const requestId = env.OPS_EXECUTION_REQUEST_ID;
  if (!/^[1-9]\d*$/.test(requestId || '') || !Number.isSafeInteger(Number(requestId))) {
    throw new Error('Production operations require an exact execution request ID');
  }
  if (!env.WALLET_RECOVERY_HEROKU_API_KEY?.trim()) {
    throw new Error('The dedicated wallet recovery environment secret is not configured');
  }
  return { actionType, requestId };
}

async function claimSelectedRequest(selection) {
  const { result } = await postControl('/ops/execution-requests/claim', { repoKey: REPO_KEY, ...selection });
  if (!result) {
    if (selection.requestId) throw new Error('The selected production request is not confirmed and available');
    return null;
  }
  if (!result.id || result.repo_key !== REPO_KEY || result.action_type !== selection.actionType ||
      (selection.requestId && String(result.id) !== selection.requestId)) {
    throw new Error('Control plane claim does not match the selected action and request');
  }
  return result;
}

function requestPath(request, operation) {
  return '/ops/execution-requests/' + encodeURIComponent(request.id) + '/' + operation;
}

export async function authorizeProductionRequest(request, approvedSha = null, control = requestControl) {
  const { result } = await control(requestPath(request, 'production-authorization'), {
    headers: approvedSha ? { 'X-Ops-Deploy-Sha': approvedSha } : {}
  });
  if (result?.appName !== HEROKU_RECOVERY_APP || result?.requestId !== String(request.id) ||
      result?.actionType !== request.action_type || result?.approvedSha !== approvedSha) {
    throw new Error('Production authorization does not match the recovery app, request, action and SHA');
  }
  return result.appName;
}

export function prepareApprovedDeploy(request, git = (args) => run('git', args), checkoutSha = process.env.GITHUB_SHA) {
  const approvedSha = request.approved_sha;
  if (typeof approvedSha !== 'string' || !FULL_SHA.test(approvedSha)) {
    throw new Error('Deployment requires a full approved SHA');
  }
  if (!FULL_SHA.test(checkoutSha || '') || git(['rev-parse', '--verify', 'HEAD^{commit}']) !== checkoutSha) {
    throw new Error('Deployment requires the trusted main checkout');
  }
  try {
    git(['merge-base', '--is-ancestor', approvedSha, 'HEAD']);
  } catch {
    throw new Error('Approved SHA is not in the trusted main checkout history');
  }
  return approvedSha;
}

export function createReviewedDeployCommit(approvedSha, git = (args) => run('git', args)) {
  if (!FULL_SHA.test(approvedSha || '')) throw new Error('Deployment requires a full approved SHA');
  const tree = git(['rev-parse', '--verify', approvedSha + '^{tree}']);
  if (!FULL_SHA.test(tree) || git(['cat-file', '-t', tree]) !== 'tree') {
    throw new Error('Approved SHA does not contain a deployment tree');
  }
  // Recovery builds from the pnpm workspace root, not the API-only npm tree.
  for (const file of [
    'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
    'apps/api/package.json', 'apps/api/server.js', 'apps/api/clock.js'
  ]) {
    if (git(['cat-file', '-t', tree + ':' + file]) !== 'blob') {
      throw new Error('Reviewed recovery tree is missing ' + file);
    }
  }
  const procfile = git(['show', tree + ':Procfile']);
  if (!/^web:[ \t]*pnpm --dir apps\/api start[ \t]*$/m.test(procfile) ||
      !/^clock:[ \t]*node apps\/api\/clock\.js[ \t]*$/m.test(procfile)) {
    throw new Error('Reviewed recovery Procfile must define the expected web and clock processes');
  }
  // Reuse the exact root tree; do not include source history or working-copy files.
  const commit = git([
    '-c', 'user.name=4TEEN Ops Runner', '-c', 'user.email=ops-runner@4teen.me',
    '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', 'ops: deploy reviewed wallet SHA ' + approvedSha
  ]);
  if (!FULL_SHA.test(commit)) throw new Error('Could not prepare reviewed deployment commit');
  return commit;
}

async function pushDeployCommitToHeroku(tempDir, appName, commit, apiKey) {
  const askpassPath = path.join(tempDir, 'ops-heroku-askpass.sh');
  await fs.writeFile(
    askpassPath,
    '#!/bin/sh\ncase "$1" in\n  *Username*) echo "heroku" ;;\n  *Password*) echo "$HEROKU_API_KEY" ;;\n  *) echo "" ;;\nesac\n',
    { mode: 0o700 }
  );
  run('git', [
    '-c', 'http.followRedirects=false', '-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null',
    '-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no',
    'push', '--force', 'https://git.heroku.com/' + appName + '.git', commit + ':refs/heads/main'
  ], {
    failure: 'Heroku Git deployment failed',
    env: { HEROKU_API_KEY: apiKey, GIT_ASKPASS: askpassPath, GIT_TERMINAL_PROMPT: '0' }
  });
}

async function restartHerokuApp(appName, apiKey) {
  const response = await fetch('https://api.heroku.com/apps/' + appName + '/dynos', {
    method: 'DELETE',
    redirect: 'error',
    headers: {
      Accept: 'application/vnd.heroku+json; version=3',
      Authorization: 'Bearer ' + apiKey,
      'User-Agent': '4teen-ops-runner'
    }
  });

  if (!response.ok) throw new Error('Heroku restart failed with status ' + response.status);
  return appName;
}

async function findOrCreateDraftPr(branchName, taskId, taskTitle) {
  const repository = getEnv('GITHUB_REPOSITORY');
  const [owner, repo] = repository.split('/');
  const url = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo) + '/pulls';
  const headers = {
    Authorization: 'Bearer ' + getEnv('GITHUB_TOKEN'),
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': '4teen-ops-runner'
  };
  const searchParams = new URLSearchParams({ state: 'open', head: owner + ':' + branchName, base: DEFAULT_BRANCH });
  const search = await fetch(url + '?' + searchParams, { headers, redirect: 'error' });
  if (!search.ok) throw new Error('GitHub PR lookup failed with status ' + search.status);
  const existing = await readJson(search);
  if (Array.isArray(existing) && existing[0]?.html_url) return { created: false, url: existing[0].html_url };

  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers,
    body: JSON.stringify({
      title: '[Ops] Task #' + taskId + ': ' + taskTitle,
      head: branchName,
      base: DEFAULT_BRANCH,
      draft: true,
      body: 'Created from a confirmed 4TEEN Ops request. Review the branch diff before merging.'
    })
  });
  if (!response.ok) throw new Error('GitHub PR creation failed with status ' + response.status + '; check the prepared task branch');
  const payload = await readJson(response);
  return { created: true, url: payload?.html_url || '' };
}

async function processPublish(request) {
  const branchName = 'codex/ops-task-' + Number(request.task_id || 0);
  const { item: workOrder } = await requestControl(requestPath(request, 'work-order'));
  const pr = await findOrCreateDraftPr(branchName, request.task_id, workOrder?.title || ('Task ' + request.task_id));
  return {
    status: 'done',
    summary: pr.created ? 'Opened draft PR for the prepared branch' : 'Draft PR already exists',
    resultMessage: pr.url || ('Branch ' + branchName + ' is available on origin.'),
    details: { branchName, pullRequestUrl: pr.url || null }
  };
}

async function processDeploy(request, apiKey) {
  const approvedSha = prepareApprovedDeploy(request);
  const commit = createReviewedDeployCommit(approvedSha);
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '4teen-wallet-heroku-'));
  try {
    const appName = await authorizeProductionRequest(request, approvedSha);
    await pushDeployCommitToHeroku(tempDir, appName, commit, apiKey);
    return {
      status: 'done',
      summary: 'Wallet backend deploy completed',
      resultMessage: 'Heroku app: ' + appName + '\nReviewed SHA: ' + approvedSha,
      details: { approvedSha, deployCommit: commit, herokuApp: appName }
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

async function processRestart(request, apiKey) {
  const appName = await authorizeProductionRequest(request);
  await restartHerokuApp(appName, apiKey);
  return {
    status: 'done',
    summary: 'Wallet dynos restarted',
    resultMessage: 'Restart requested for Heroku app ' + appName + '.',
    details: { herokuApp: appName }
  };
}

async function main() {
  const selection = readRunnerSelection();
  const request = await claimSelectedRequest(selection);
  if (!request) {
    log('idle', { repoKey: REPO_KEY });
    return;
  }
  log('claimed', { requestId: request.id, taskId: request.task_id, actionType: request.action_type });

  let result;
  try {
    if (selection.actionType === 'publish') result = await processPublish(request);
    else if (selection.actionType === 'deploy') result = await processDeploy(request, getEnv('WALLET_RECOVERY_HEROKU_API_KEY'));
    else if (selection.actionType === 'restart') result = await processRestart(request, getEnv('WALLET_RECOVERY_HEROKU_API_KEY'));
    else throw new Error('Unsupported runner action');
  } catch (error) {
    await postControl(requestPath(request, 'finish'), {
      status: 'blocked',
      summary: 'Runner failed while processing request',
      resultMessage: error.message
    }).catch(() => null);
    throw error;
  }
  // Do not mark a provider action "blocked" just because reporting its outcome failed.
  await postControl(requestPath(request, 'finish'), result);
  log('finished', { requestId: request.id, status: result.status, summary: result.summary });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write((error?.message || 'Ops runner failed') + '\n');
    process.exitCode = 1;
  });
}
