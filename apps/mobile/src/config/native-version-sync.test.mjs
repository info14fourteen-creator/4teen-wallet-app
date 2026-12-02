import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('local Android native project matches the Expo app version', () => {
  const config = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
  const gradle = readFileSync(new URL('../../android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(gradle, new RegExp(`versionName "${config.expo.version.replaceAll('.', '\\.')}"`));
});

test('wallet stays portrait on phones and iPads', () => {
  const config = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
  assert.equal(config.expo.orientation, 'portrait');
  assert.equal(config.expo.ios.requireFullScreen, true);
  assert.deepEqual(config.expo.ios.infoPlist['UISupportedInterfaceOrientations~ipad'], [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
  ]);
});
