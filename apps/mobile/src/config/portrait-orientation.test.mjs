import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const app = fileURLToPath(new URL('../../', import.meta.url));

test('Expo generates a portrait-only wallet for iPhone, iPad, and Android', () => {
  const cli = require.resolve('expo/bin/cli');
  const config = JSON.parse(execFileSync(process.execPath, [cli, 'config', '--type', 'introspect', '--json'], {
    cwd: app,
    encoding: 'utf8',
    timeout: 45000,
  }));
  assert.equal(config.orientation, 'portrait');
  const { ios, android } = config._internal.modResults;
  assert.deepEqual(ios.infoPlist.UISupportedInterfaceOrientations, ['UIInterfaceOrientationPortrait']);
  assert.deepEqual(ios.infoPlist['UISupportedInterfaceOrientations~ipad'], ['UIInterfaceOrientationPortrait']);
  assert.equal(ios.infoPlist.UIRequiresFullScreen, true);
  const application = android.manifest.manifest.application[0];
  const main = application.activity.find(({ $ }) => /(?:^|\.)MainActivity$/.test($['android:name']));
  assert.equal(main.$['android:screenOrientation'], 'portrait');
  assert.ok(application.property?.some(({ $ }) =>
    $['android:name'] === 'android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY' &&
    $['android:value'] === 'true'
  ), 'Android 16 must keep orientation restrictions on supported larger screens');
});
