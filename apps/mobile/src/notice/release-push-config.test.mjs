import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const cwd = fileURLToPath(new URL('../../', import.meta.url));
const readConfig = (overrides = {}) => JSON.parse(execFileSync(process.execPath, ['-e', `
  const {expo: config} = require('./app.json');
  process.stdout.write(JSON.stringify(require('./app.config.js')({ config })));
`], { cwd, env: { PATH: process.env.PATH, ...overrides } }));

test('a local build cannot silently omit Wallet alerts solely because flags are absent', () => {
  const config = readConfig();
  assert.equal(config.extra.incomingPushEnabled, true);
  assert.ok(config.plugins.some(plugin => plugin[0] === 'expo-notifications'));
  assert.equal(readConfig({ WALLET_INCOMING_PUSH: 'false' }).extra.incomingPushEnabled, undefined);
});

test('preview and production explicitly opt into production APNs and preserve Android Firebase config', () => {
  const { build } = require('../../eas.json');
  for (const profile of [build.preview, build.production]) {
    assert.equal(profile.env.WALLET_INCOMING_PUSH, 'true');
    const config = readConfig({ ...profile.env, WALLET_GOOGLE_SERVICES_FILE: '/inputs/google-services.json' });
    assert.equal(config.plugins.find(plugin => plugin[0] === 'expo-notifications')[1].mode, 'production');
    assert.equal(config.android.googleServicesFile, '/inputs/google-services.json');
  }
});
