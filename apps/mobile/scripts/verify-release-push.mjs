// Read the Expo config from a built archive, not from the source checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const artifact = process.argv[2];
const target = ({ ipa: 'ios', apk: 'android', aab: 'android' })[artifact?.split('.').at(-1)];
if (!artifact || !target) throw new Error('Usage: node verify-release-push.mjs build.ipa|build.apk|build.aab');
const zip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' });
const configPath = target === 'ios'
  ? zip('-Z1', artifact).split('\n').find(name => /^Payload\/[^/]+\.app\/EXConstants\.bundle\/app\.config$/.test(name))
  : artifact.endsWith('.aab') ? 'base/assets/app.config' : 'assets/app.config';
if (!configPath) throw new Error('Missing embedded Expo configuration');
const config = JSON.parse(zip('-p', artifact, configPath));
const plugin = config.plugins?.find(item => Array.isArray(item) && item[0] === 'expo-notifications')?.[1];
const appId = target === 'ios' ? config.ios?.bundleIdentifier : config.android?.package;
if (appId !== 'me.fourteen.wallet' || config.extra?.incomingPushEnabled !== true ||
    !config.extra?.eas?.projectId || plugin?.defaultChannel !== 'incoming-transfers' ||
    (target === 'ios' && plugin?.mode !== 'production') ||
    (target === 'android' && !config.android?.googleServicesFile)) {
  throw new Error(`${basename(artifact)}: incomplete production Wallet alerts config`);
}
if (process.argv[3]) {
  const entitlements = readFileSync(process.argv[3], 'utf8');
  if (!/<key>aps-environment<\/key>\s*<string>production<\/string>/.test(entitlements))
    throw new Error('The signed iOS app lacks production APNs');
}
console.log(`${basename(artifact)}: production Wallet alerts config present`);
