const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const {
  GITHUB_OIDC_AUDIENCE,
  resolveRepositoryForRepoKey,
  validateGithubRunnerClaims,
  verifyGithubActionsOidcToken
} = require('./githubOidc');
const { dispatchExecutionRequest } = require('./githubRemoteRunner');
const {
  assertExecutionRequestAccess,
  assertExecutionRequestClaim,
  claimExecutionRequest,
  confirmExecutionRequestByCode,
  finishExecutionRequest,
  issueExecutionRequest
} = require('./executionRequests');
const { pool } = require('../../db/pool');

const sha = 'a'.repeat(40);
const release = 'b'.repeat(40);
const repo = resolveRepositoryForRepoKey('wallet-app');
const workflowRef = `${repo}/.github/workflows/ops-remote-runner.yml@refs/heads/main`;
const claims = {
  repository: repo, ref: 'refs/heads/main', workflow_ref: workflowRef,
  workflow_sha: sha, sha, event_name: 'repository_dispatch', run_id: '1042', run_attempt: '1'
};
const productionEnvironment = 'wallet-recovery-production';
const auth = (overrides = {}, trustedWorkflowSha = sha, productionEnabled = true) =>
  validateGithubRunnerClaims({ ...claims, ...overrides }, { trustedWorkflowSha, productionEnabled });
const prodAuth = (overrides = {}) => auth({
  environment: productionEnvironment, event_name: 'workflow_dispatch', ...overrides
});

test('runner provenance requires the exact trusted repository, ref, workflow and immutable revision', () => {
  assert.equal(auth().repoKey, 'wallet-app');
  assert.ok(auth().claimOwner);
  for (const values of [
    { repository: 'example/wallet' }, { ref: undefined }, { ref: 'refs/heads/staging' },
    { workflow_ref: undefined }, { workflow_ref: `${workflowRef}-old` },
    { job_workflow_ref: 'example/wallet/.github/workflows/other.yml@refs/heads/main' },
    { workflow_sha: release }, { sha: release }, { event_name: 'pull_request' },
    { run_id: undefined }, { run_attempt: undefined }
  ]) assert.throws(() => auth(values), { status: 403 });
  assert.throws(() => auth({}, ''), { status: 403 });
});

test('offline signed tokens must verify the trusted issuer, audience and claims', async () => {
  const { generateKeyPair, SignJWT } = require('jose');
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const sign = (audience, tokenClaims = claims) => new SignJWT(tokenClaims)
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://token.actions.githubusercontent.com')
    .setAudience(audience).setIssuedAt().setExpirationTime('1m').sign(privateKey);
  // Require the offline verification seam before constructing a token; the
  // test never queries GitHub's live key service.
  assert.match(verifyGithubActionsOidcToken.toString(), /verificationKey\s*=/);
  const options = { verificationKey: publicKey, trustedWorkflowSha: sha };
  assert.deepEqual(await verifyGithubActionsOidcToken(await sign(GITHUB_OIDC_AUDIENCE), options), auth());
  await assert.rejects(verifyGithubActionsOidcToken(await sign('synthetic-other-audience'), options), { status: 401 });
  const productionToken = await sign(GITHUB_OIDC_AUDIENCE, {
    ...claims, event_name: 'workflow_dispatch', environment: productionEnvironment
  });
  assert.deepEqual(await verifyGithubActionsOidcToken(productionToken, { ...options, productionEnabled: true }), prodAuth());
  await assert.rejects(verifyGithubActionsOidcToken(productionToken, {
    ...options, productionEnabled: false
  }), { status: 403 });
});

test('only an enabled manual run in the exact signed environment has the production role', () => {
  const runner = prodAuth();
  assert.equal(runner.role, 'production');
  assert.equal(auth({ event_name: 'workflow_dispatch' }).role, 'publish');
  assert.equal(auth({ event_name: 'schedule' }).role, 'publish');
  assert.notEqual(runner.claimOwner, auth({ event_name: 'workflow_dispatch' }).claimOwner);
  assert.throws(() => prodAuth({ environment: 'preview' }), { status: 403 });
  assert.throws(() => prodAuth({ event_name: 'schedule' }), { status: 403 });
  assert.throws(() => auth({ environment: productionEnvironment, event_name: 'workflow_dispatch' }, sha, false), { status: 403 });
});

test('production authorization and mutation require the running claim from this exact job role, run and attempt', () => {
  const runner = prodAuth();
  const admin = { kind: 'admin' };
  const record = {
    id: 7, repo_key: 'wallet-app', action_type: 'deploy', status: 'running',
    confirmed_at: new Date(0), runner_claim_owner: runner.claimOwner, approved_sha: release
  };
  assert.doesNotThrow(() => assertExecutionRequestAccess(record, runner, {
    productionAuthorization: true, deploySha: release
  }));
  for (const other of [auth(), prodAuth({ run_id: '1043' }), prodAuth({ run_attempt: '2' }), admin]) {
    assert.throws(() => assertExecutionRequestAccess(record, other, {
      productionAuthorization: true, deploySha: release
    }), { status: 403 });
    assert.throws(() => assertExecutionRequestAccess(record, other, { mutation: true }), { status: 403 });
  }
  assert.throws(() => assertExecutionRequestAccess(record, runner, {
    productionAuthorization: true, deploySha: sha
  }), { status: 409 });
  assert.throws(() => assertExecutionRequestAccess({ ...record, approved_sha: null }, runner, {
    productionAuthorization: true
  }), { status: 409 });
  assert.throws(() => assertExecutionRequestAccess({ ...record, status: 'done' }, runner, {
    productionAuthorization: true, deploySha: release
  }), { status: 409 });
  assert.throws(() => assertExecutionRequestAccess({ ...record, confirmed_at: null }, runner, {
    productionAuthorization: true, deploySha: release
  }), { status: 409 });
  assert.doesNotThrow(() => assertExecutionRequestAccess(record, admin));
  assert.doesNotThrow(() => assertExecutionRequestAccess({
    ...record, action_type: 'apply', runner_claim_owner: null
  }, admin, { mutation: true }));
});

test('only the approved automation actions are remotely claimable; local apply remains supported', () => {
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'apply', auth()), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'deploy', { kind: 'admin' }), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('website', 'deploy', auth()), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'apply'), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'deploy', auth()), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'restart', auth()), { status: 403 });
  assert.throws(() => assertExecutionRequestClaim('wallet-app', 'publish', prodAuth()), { status: 403 });
  assert.doesNotThrow(() => assertExecutionRequestClaim('wallet-app', 'publish', auth()));
  assert.doesNotThrow(() => assertExecutionRequestClaim('wallet-app', 'deploy', prodAuth()));
  assert.doesNotThrow(() => assertExecutionRequestClaim('wallet-app', 'restart', prodAuth()));
  assert.doesNotThrow(() => assertExecutionRequestClaim('wallet-app', 'apply', { kind: 'admin' }));
});

test('deploy intent requires an explicit full reviewed SHA before touching the database', async (t) => {
  const query = t.mock.method(pool, 'query', async () => {
    throw new Error('unexpected database call');
  });
  for (const approvedSha of [undefined, 'main', 'a'.repeat(39)]) {
    await assert.rejects(issueExecutionRequest({ actionType: 'deploy', approvedSha }), { status: 422 });
  }
  assert.equal(query.mock.callCount(), 0);
});

test('a stale confirmation cannot update or dispatch after its approval record changes', async (t) => {
  const codeHash = createHash('sha256').update('012345').digest('hex');
  let raced = false;
  t.mock.method(pool, 'query', async (sql, values) => {
    if (/^\s*(CREATE|ALTER)\b/.test(sql) || /SET status = 'expired'/.test(sql)) return { rows: [] };
    if (/SELECT \*\s+FROM ops_execution_requests/.test(sql)) {
      return { rows: [{ id: 7, action_type: 'deploy', approved_sha: release }] };
    }
    assert.match(sql, /WHERE id = \$1 AND status = 'awaiting_confirmation'/);
    assert.match(sql, /confirmation_code_hash = \$3[\s\S]*approved_sha IS NOT DISTINCT FROM \$4/);
    assert.deepEqual(values, [7, 'fake-chat', codeHash, release]);
    raced = true;
    return { rows: [] };
  });
  assert.deepEqual(await confirmExecutionRequestByCode({ chatId: 'fake-chat', code: '012345' }), {
    confirmed: false, notFound: true
  });
  assert.equal(raced, true);
});

test('a deployment claim atomically pins the selected request ID and excludes unapproved rows', async (t) => {
  const runner = prodAuth();
  const record = {
    id: 7, action_type: 'deploy', repo_key: 'wallet-app', approved_sha: release,
    status: 'running', runner_claim_owner: runner.claimOwner
  };
  const transactions = [];
  const client = {
    query: async (sql, values) => {
      transactions.push(sql.trim());
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      assert.match(sql, /confirmed_at IS NOT NULL AND runner_claim_owner IS NULL/);
      assert.match(sql, /approved_sha ~/);
      assert.match(sql, /FOR UPDATE SKIP LOCKED/);
      assert.match(sql, /runner_claim_owner = \$4/);
      assert.match(sql, /id = \$5::bigint/);
      assert.deepEqual(values, ['wallet-app', 'deploy', 'github-actions-wallet-app', runner.claimOwner, '7']);
      return { rows: [record] };
    },
    release() { transactions.push('release'); }
  };
  t.mock.method(pool, 'query', async () => ({ rows: [] }));
  t.mock.method(pool, 'connect', async () => client);
  for (const requestId of [undefined, '0', 'abc', '9007199254740992']) {
    await assert.rejects(claimExecutionRequest({
      auth: runner, repoKey: 'wallet-app', actionType: 'deploy', requestId
    }), { status: 422 });
  }
  assert.equal(transactions.length, 0);
  const result = await claimExecutionRequest({
    auth: runner, repoKey: 'wallet-app', actionType: 'deploy', requestId: '7', runnerId: 'display-only'
  });
  assert.equal(result, record);
  assert.deepEqual([transactions[0], ...transactions.slice(-2)], ['BEGIN', 'COMMIT', 'release']);
});

test('finishing a deployment fails closed when the running claim is no longer current', async (t) => {
  const runner = prodAuth();
  const record = {
    id: 7, action_type: 'deploy', repo_key: 'wallet-app', approved_sha: release,
    status: 'running', confirmed_at: new Date(0), runner_claim_owner: runner.claimOwner
  };
  let updates = 0;
  t.mock.method(pool, 'query', async (sql, values) => {
    if (/SELECT \*\s+FROM ops_execution_requests/.test(sql)) return { rows: [record] };
    assert.match(sql, /WHERE id = \$1 AND status = 'running'/);
    assert.match(sql, /runner_claim_owner IS NOT DISTINCT FROM \$7/);
    assert.equal(values[6], runner.claimOwner);
    updates += 1;
    return { rows: [] };
  });
  await assert.rejects(finishExecutionRequest(7, { auth: runner, status: 'done' }), { status: 409 });
  assert.equal(updates, 1);
});

test('only publish dispatches automatically, with identifiers and no redirects', async () => {
  assert.match(dispatchExecutionRequest.toString(), /fetchImpl\s*=/, 'dispatch must accept an isolated fetch');
  const calls = [];
  const config = {
    GITHUB_REMOTE_TOKEN: 'fake-github', GITHUB_REMOTE_OWNER: 'example',
    GITHUB_WALLET_REPO: 'wallet', GITHUB_WEBSITE_REPO: 'website',
    ADMIN_SYNC_TOKEN: 'fake-admin', OPENAI_API_KEY: 'fake-ai',
    OPS_REMOTE_HEROKU_API_KEY: 'fake-heroku', OPS_REMOTE_CLOUDFLARE_API_TOKEN: 'fake-cloudflare'
  };
  const fetchImpl = async (...args) => {
    calls.push(args);
    return { ok: true };
  };
  const deploy = await dispatchExecutionRequest({
    id: 7, task_id: 4, repo_key: 'wallet-app', action_type: 'deploy', approved_sha: release
  }, { config, fetchImpl });
  assert.equal(deploy.reason, 'manual_production_dispatch_required');
  const restart = await dispatchExecutionRequest({ id: 10, repo_key: 'wallet-app', action_type: 'restart' }, { config, fetchImpl });
  assert.equal(restart.reason, 'manual_production_dispatch_required');
  await dispatchExecutionRequest({ id: 11, repo_key: 'wallet-app', action_type: 'publish' }, { config, fetchImpl });
  await dispatchExecutionRequest({ id: 8, repo_key: 'wallet-app', action_type: 'apply' }, { config, fetchImpl });
  await dispatchExecutionRequest({ id: 9, repo_key: 'website', action_type: 'deploy' }, { config, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://api.github.com/repos/example/wallet/dispatches');
  assert.equal(calls[0][1].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    event_type: 'ops-execution-request',
    client_payload: { requestId: 11, repoKey: 'wallet-app' }
  });
});

test('retired credentials endpoint ships nothing and production returns only run-owned metadata', async (t) => {
  const express = require('express');
  const env = require('../../config/env');
  const runnerToken = 'fake-oidc-for-route-tests';
  const publishToken = 'fake-publish-oidc-for-route-tests';
  t.mock.method(require('./githubOidc'), 'verifyGithubActionsOidcToken', async (candidate) => {
    if (candidate === publishToken) return auth();
    assert.equal(candidate, runnerToken);
    return prodAuth();
  });
  const router = require('../../routes/ops');
  const token = 'fake-admin-for-route-tests';
  const fixtureConfig = {
    ADMIN_SYNC_TOKEN: token,
    OPS_WALLET_HEROKU_APP_NAME: 'fourteen-wallet-api',
    OPS_REMOTE_HEROKU_EMAIL: 'ops@example.invalid',
    OPS_REMOTE_HEROKU_API_KEY: 'synthetic'
  };
  const previous = Object.fromEntries(Object.keys(fixtureConfig).map((key) => [key, env[key]]));
  Object.assign(env, fixtureConfig);
  t.after(() => { Object.assign(env, previous); });
  t.mock.method(pool, 'query', async (sql) => {
    if (/WHERE id = \$1/.test(sql)) {
      return { rows: [{
        id: 7, repo_key: 'wallet-app', action_type: 'deploy', status: 'running',
        confirmed_at: new Date(0), runner_claim_owner: prodAuth().claimOwner, approved_sha: release
      }] };
    }
    return { rows: [] };
  });

  const app = express();
  app.use('/ops', router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  const base = 'http://127.0.0.1:' + server.address().port + '/ops';
  const headers = { 'X-Admin-Token': token };

  const denied = await fetch(base + '/execution-requests?adminToken=' + token);
  assert.equal(denied.status, 401);
  const listing = await fetch(base + '/execution-requests', { headers });
  assert.equal(listing.status, 200);
  assert.deepEqual(await listing.json(), { ok: true, items: [] });
  const retired = await fetch(base + '/execution-requests/7/runner-config', {
    headers: { Authorization: 'Bearer ' + runnerToken, 'X-Ops-Deploy-Sha': release }
  });
  assert.equal(retired.status, 410);
  assert.equal((await retired.json()).result, undefined);
  const authorize = base + '/execution-requests/7/production-authorization';
  const unauthorized = await fetch(authorize, {
    headers: { Authorization: 'Bearer ' + publishToken, 'X-Ops-Deploy-Sha': release }
  });
  assert.equal(unauthorized.status, 403);
  const wrongSha = await fetch(authorize, {
    headers: { Authorization: 'Bearer ' + runnerToken, 'X-Ops-Deploy-Sha': sha }
  });
  assert.equal(wrongSha.status, 409);
  assert.equal((await wrongSha.json()).result, undefined);
  const runnerConfig = await fetch(authorize, {
    headers: { Authorization: 'Bearer ' + runnerToken, 'X-Ops-Deploy-Sha': release }
  });
  assert.equal(runnerConfig.status, 200);
  assert.equal(runnerConfig.headers.get('cache-control'), 'no-store');
  const runnerResult = (await runnerConfig.json()).result;
  assert.deepEqual(runnerResult, {
    requestId: '7', actionType: 'deploy', appName: 'fourteen-wallet-api-recovery', approvedSha: release
  });
  const blog = await fetch(base + '/blog-daily-publish-config', { headers });
  assert.equal(blog.status, 410);
  assert.equal((await blog.json()).result, undefined);
});
