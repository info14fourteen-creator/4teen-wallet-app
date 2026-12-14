import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const require = createRequire(import.meta.url);
const variants = ['black', 'graphite', 'petrol', 'indigo', 'plum', 'porcelain', 'champagne', 'glacier', 'sage', 'lilac'];

test('Android enables only black on a fresh install, removes Classic and keeps referral links', async () => {
  const launcher = { action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }], category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }] };
  const link = { action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }], data: [{ $: { 'android:scheme': 'fourteenwallet' } }] };
  const mod = { manifest: { application: [{ $: { 'android:name': '.MainApplication' }, activity: [{ $: { 'android:name': '.MainActivity', 'android:exported': 'true' }, 'intent-filter': [launcher, link] }] }] } };
  const apply = () => require('../../plugins/with-launcher-icons').configureAndroidManifest(mod);
  assert.doesNotThrow(apply, 'launcher config plugin has not been applied');
  apply();
  const app = mod.manifest.application[0];
  assert.deepEqual(app.activity[0]['intent-filter'], [link]);
  assert.equal(app['activity-alias'].length, 10);
  assert.equal(app.$['android:icon'], '@mipmap/launcher_black');
  assert.equal(app.$['android:roundIcon'], '@mipmap/launcher_black');
  for (const [index, alias] of app['activity-alias'].entries()) {
    const variant = variants[index];
    assert.equal(alias.$['android:name'], '.LauncherIcon_v2_' + variant);
    assert.equal(alias.$['android:targetActivity'], '.MainActivity');
    assert.equal(alias.$['android:icon'], '@mipmap/launcher_' + variant);
    assert.equal(alias.$['android:enabled'], String(variant === 'black'));
    assert.deepEqual(alias['intent-filter'], [launcher]);
  }
});

test('all 16 languages cover the icon chooser and its ten labels', async () => {
  const keys = ['App icon', 'Choose the icon shown on your home screen.', 'App icon changed.', 'Unable to change the app icon.', 'App icon selection is unavailable on this device.', 'Current app icon', ...variants];
  const copy = await import('../i18n/app-icon-copy.ts');
  const en = copy.appIconCopy.en;
  assert.equal(Object.keys(copy.appIconCopy).length, 16);
  for (const [locale, labels] of Object.entries(copy.appIconCopy)) {
    for (const key of keys) assert.ok(labels[key]?.trim(), locale + ': ' + key);
    if (locale !== 'en') assert.notEqual(labels['App icon'], en['App icon'], locale);
  }
});

test('release config uses new black artwork as the iOS primary and Android alternate fallback', () => {
  const { expo } = require('../../app.json');
  assert.equal(expo.icon, './assets/launcher-icons/black.png');
  assert.equal(expo.ios.icon, './assets/launcher-icons/black.png');
  assert.equal(expo.android.adaptiveIcon.foregroundImage, './assets/launcher-icons/previews/black.png');
});

test('release bundles contain ten 1024px opaque originals, excluding quartz', () => {
  const icons = require('../../assets/launcher-icons/catalog.json');
  assert.deepEqual(icons, variants);
  for (const name of icons) {
    const png = readFileSync(new URL('../../assets/launcher-icons/' + name + '.png', import.meta.url));
    assert.equal(png.readUInt32BE(16), 1024);
    assert.equal(png.readUInt32BE(20), 1024);
    assert.equal(png[25], 2, name + ' must be opaque RGB for iOS');
  }
});
