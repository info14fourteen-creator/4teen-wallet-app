import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Exercise the exit status of the short run: steps under the Actions shell.
const ci = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
const checks = ci.split(/^\s*- name: /m)
  .filter(step => /^(Typecheck|Lint|Test)\b/.test(step))
  .flatMap(step => {
    const command = /^\s+run: ([^\n]+)/m.exec(step)?.[1];
    return command ? [[step.split('\n')[0].split(' ')[0], command]] : [];
  });

test('a failing check makes the CI step fail', () => {
  assert.doesNotMatch(ci, /(?:^|\n)[ \t]*continue-on-error\s*:/);
  assert.match(ci, /(?:^|\n)[ \t]*shell: bash\s*(?:\n|$)/);
  assert.deepEqual([...new Set(checks.map(([kind]) => kind))].sort(), ['Lint', 'Test', 'Typecheck']);
  for (const [kind, command] of checks) {
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `pnpm() { return 73; }; ${command}`]);
    assert.equal(result.status, 73, kind + ': ' + command);
  }
});

test('CI runs the actual mobile compiler and both package test suites', () => {
  const commands = checks.map(([, command]) => command);
  assert.ok(commands.includes('pnpm --dir apps/mobile run typecheck'));
  assert.ok(commands.includes('pnpm --dir apps/mobile run test'));
  assert.ok(commands.includes('pnpm --dir apps/api run test'));
});
