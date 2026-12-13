import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const sha = 'a'.repeat(40);

async function importRunner() {
  const source = await readFile(new URL('./ops-remote-runner.mjs', import.meta.url), 'utf8');
  assert.match(source, /if \(process\.argv\[1\] && fileURLToPath/, 'import must not start the runner');
  return import('./ops-remote-runner.mjs');
}

test('remote control uses the pinned HTTPS origin, runner identity and no redirects', async () => {
  const { requestControl } = await importRunner();
  const call = [];
  const deps = {
    getToken: async () => 'synthetic-runner-token',
    fetchImpl: async (...args) => {
      call.push(args);
      return { ok: true, json: async () => ({ ok: true }) };
    }
  };
  await requestControl('/ops/execution-requests/claim', { method: 'POST' }, deps);
  assert.equal(call[0][0], 'https://fourteen-wallet-api-recovery-609906b2706c.herokuapp.com/ops/execution-requests/claim');
  assert.equal(call[0][1].redirect, 'error');
  assert.equal(new Headers(call[0][1].headers).get('authorization'), 'Bearer synthetic-runner-token');
});

test('deploy selection validates the approved SHA on trusted main before staging or credentials', async () => {
  const { prepareApprovedDeploy } = await importRunner();
  const calls = [];
  const git = (args) => {
    calls.push(args);
    return sha;
  };
  assert.throws(() => prepareApprovedDeploy({ approved_sha: '' }, git, sha), /approved SHA/i);
  assert.equal(calls.length, 0);
  assert.throws(() => prepareApprovedDeploy({ approved_sha: sha }, () => 'b'.repeat(40), sha), /trusted main/i);
  assert.throws(() => prepareApprovedDeploy({ approved_sha: sha }, ([command]) => {
    if (command === 'merge-base') throw new Error('not an ancestor');
    return sha;
  }, sha), /approved SHA/i);
  assert.equal(prepareApprovedDeploy({ approved_sha: sha }, git, sha), sha);
  assert.deepEqual(calls, [['rev-parse', '--verify', 'HEAD^{commit}'], ['merge-base', '--is-ancestor', sha, 'HEAD']]);
});

test('recovery deployment preserves the reviewed workspace tree and both process types without source history', async () => {
  const { createReviewedDeployCommit } = await importRunner();
  const tree = 'b'.repeat(40);
  const commit = 'c'.repeat(40);
  const calls = [];
  const git = (args) => {
    calls.push(args);
    return {
      'rev-parse': tree,
      'cat-file': args[2] === tree ? 'tree' : 'blob',
      show: 'web: pnpm --dir apps/api start\nclock: node apps/api/clock.js',
      '-c': commit
    }[args[0]];
  };
  assert.equal(createReviewedDeployCommit(sha, git), commit);
  assert.deepEqual(calls, [
    ['rev-parse', '--verify', sha + '^{tree}'],
    ['cat-file', '-t', tree],
    ...['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'apps/api/package.json', 'apps/api/server.js', 'apps/api/clock.js']
      .map((file) => ['cat-file', '-t', tree + ':' + file]),
    ['show', tree + ':Procfile'],
    ['-c', 'user.name=4TEEN Ops Runner', '-c', 'user.email=ops-runner@4teen.me',
      '-c', 'commit.gpgsign=false', 'commit-tree', tree, '-m', 'ops: deploy reviewed wallet SHA ' + sha]
  ]);
  assert.throws(() => createReviewedDeployCommit(sha, ([command, , object]) => {
    if (command === 'show') return 'web: pnpm --dir apps/api start';
    return command === 'rev-parse' ? tree : (object === tree ? 'tree' : 'blob');
  }), /clock process/i);
});

test('runner requires a manual production job, one exact ID, and the new environment secret', async () => {
  const { readRunnerSelection } = await importRunner();
  const publish = { GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'schedule', OPS_RUNNER_ACTION: 'publish' };
  assert.deepEqual(readRunnerSelection(publish), { actionType: 'publish', requestId: null });
  const prod = {
    ...publish, GITHUB_EVENT_NAME: 'workflow_dispatch', OPS_RUNNER_ACTION: 'deploy',
    OPS_EXECUTION_REQUEST_ID: '47', WALLET_RECOVERY_HEROKU_API_KEY: 'synthetic'
  };
  assert.deepEqual(readRunnerSelection(prod), { actionType: 'deploy', requestId: '47' });
  assert.throws(() => readRunnerSelection({ ...prod, GITHUB_EVENT_NAME: 'schedule' }), /manual/i);
  assert.throws(() => readRunnerSelection({ ...prod, OPS_EXECUTION_REQUEST_ID: '' }), /request ID/i);
  assert.throws(() => readRunnerSelection({
    ...prod, WALLET_RECOVERY_HEROKU_API_KEY: '', OPS_REMOTE_HEROKU_API_KEY: 'old-synthetic'
  }), /dedicated/i);
});

test('provider authorization only accepts recovery metadata for the same request, action and SHA', async () => {
  const { authorizeProductionRequest } = await importRunner();
  const request = { id: '7', action_type: 'deploy' };
  const result = { appName: 'fourteen-wallet-api-recovery', requestId: '7', actionType: 'deploy', approvedSha: sha };
  const control = async (pathname, init) => {
    assert.equal(pathname, '/ops/execution-requests/7/production-authorization');
    assert.deepEqual(init.headers, { 'X-Ops-Deploy-Sha': sha });
    return { result };
  };
  assert.equal(await authorizeProductionRequest(request, sha, control), result.appName);
  for (const override of [{ appName: 'fourteen-wallet-api' }, { requestId: '8' },
    { actionType: 'restart' }, { approvedSha: 'c'.repeat(40) }]) {
    await assert.rejects(authorizeProductionRequest(request, sha, async () => ({ result: { ...result, ...override } })),
      /authorization does not match/i);
  }
});

test('the privileged workflow runs only on main without dispatch-controlled origin or workspace installation', async () => {
  const workflow = await readFile(new URL('../workflows/ops-remote-runner.yml', import.meta.url), 'utf8');
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(workflow, /OPS_EXPORT_BASE_URL|pnpm install|ADMIN_SYNC_TOKEN/);
  assert.doesNotMatch(workflow, /^concurrency:/m);
  const [, publish, production] = /\n  publish:\n([\s\S]*?)\n  production:\n([\s\S]*)/.exec(workflow) || [];
  assert.ok(publish && production);
  assert.doesNotMatch(publish, /environment:|WALLET_RECOVERY_HEROKU_API_KEY/);
  assert.match(publish, /group: ops-remote-runner-wallet-publish/);
  assert.match(production, /environment: wallet-recovery-production/);
  assert.match(production, /github\.event_name == 'workflow_dispatch'/);
  assert.match(production, /group: ops-remote-runner-wallet-production/);
  assert.match(production, /WALLET_RECOVERY_HEROKU_API_KEY: \$\{\{ secrets\.WALLET_RECOVERY_HEROKU_API_KEY \}\}/);
  assert.doesNotMatch(production, /GITHUB_TOKEN|pull-requests: write/);
});
