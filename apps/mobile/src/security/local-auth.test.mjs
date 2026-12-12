import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./local-auth.ts', import.meta.url), 'utf8');
const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const initial = '583416';
const replacement = '691728';
const different = '247395';

function device({ pin = null, autoLock = '1m', dev = false } = {}) {
  const values = new Map();
  const listeners = new Set();
  let elapsed = 1_000;
  let deletion = false;
  let pausedWrite;
  const appState = {
    currentState: 'active',
    addEventListener(event, listener) {
      assert.equal(event, 'change');
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const deps = {
    '../privacy/secure-store': {
      async getItemAsync(key) { return values.get(key) ?? null; },
      async setItemAsync(key, value) {
        if (pausedWrite?.key === key) {
          const pause = pausedWrite;
          pausedWrite = undefined;
          pause.reached();
          await pause.pending;
        }
        values.set(key, value);
      },
      async deleteItemAsync(key) { values.delete(key); },
    },
    '../privacy/deletion-barrier': { isLocalDeletionInProgress: () => deletion },
    'expo-local-authentication': {},
    'react-native': { AppState: appState },
  };
  const auth = {};
  new Function('exports', 'require', 'performance', '__DEV__', output)(auth, name => {
    assert.ok(name in deps, name);
    return deps[name];
  }, { now: () => elapsed }, dev);
  if (pin !== null) values.set(auth.PASSCODE_KEY, pin);
  values.set(auth.AUTO_LOCK_MODE_KEY, autoLock);
  values.set(auth.BIOMETRICS_KEY, '1');
  return {
    auth,
    updateStoredPin(value) { values.set(auth.PASSCODE_KEY, value); },
    pauseWrite(key) {
      const { promise: reached, resolve: markReached } = Promise.withResolvers();
      const { promise: pending, resolve: resume } = Promise.withResolvers();
      pausedWrite = { key, reached: markReached, pending };
      return { reached, resume };
    },
    advance(ms) { elapsed += ms; },
    freeze() { deletion = true; },
    state(value) { appState.currentState = value; for (const listener of listeners) listener(value); },
  };
}

test('first-time setup keeps the on-device format and restores the default lock timer', async () => {
  const { auth } = device({ autoLock: 'disabled' });
  assert.equal(await auth.savePasscode(initial), true);
  assert.equal(await auth.hasPasscode(), true);
  assert.equal(await auth.verifyPasscode(initial), true);
  assert.equal(await auth.getAutoLockMode(), auth.DEFAULT_AUTO_LOCK_MODE);
});

test('first-time setup preserves any existing PIN and concurrent setup only succeeds once', async () => {
  const { auth } = device({ pin: initial });
  assert.equal(await auth.savePasscode(replacement), false);
  assert.equal(await auth.verifyPasscode(initial), true);
  assert.equal(await auth.verifyPasscode(replacement), false);
  const empty = device().auth;
  assert.deepEqual(await Promise.all([empty.savePasscode(initial), empty.savePasscode(replacement)]), [true, false]);
});

test('existing PINs remain verifiable in development with synthetic device storage', async () => {
  const { auth } = device({ pin: initial, dev: true });
  assert.equal(await auth.verifyPasscode(initial), true);
  assert.equal(await auth.verifyPasscode(different), false);
  assert.equal(await device({ dev: true }).auth.verifyPasscode(initial), false);
});

test('setup and verification fail closed for a nonempty invalid storage record', async () => {
  const { auth } = device({ pin: 'invalid-record' });
  assert.equal(await auth.hasPasscode(), true);
  assert.equal(await auth.verifyPasscode('invalid-record'), false);
  assert.equal(await auth.savePasscode(initial), false);
});

test('first-time confirmation keeps its draft on a mismatch and reports setup success after a match', async () => {
  const { auth } = device();
  assert.equal(auth.setPasscodeDraft(initial), true);
  assert.equal(await auth.confirmPasscodeDraft(different), 'mismatch');
  assert.equal(await auth.hasPasscode(), false);
  assert.equal(await auth.confirmPasscodeDraft(initial), 'created');
  assert.equal(await auth.verifyPasscode(initial), true);
});

test('the confirmation API treats a setup draft as first-time only', async () => {
  const { auth } = device({ pin: initial });
  assert.equal(auth.setPasscodeDraft(replacement), true);
  assert.equal(await auth.confirmPasscodeDraft(replacement), 'restart');
  assert.equal(await auth.verifyPasscode(initial), true);
});

test('a PIN change requires fresh authorization and confirmation and cannot reuse it', async () => {
  const { auth } = device({ pin: initial });
  assert.equal(await auth.authorizePasscodeChange(different), null);
  const approval = await auth.authorizePasscodeChange(initial);
  assert.ok(approval);
  assert.equal(auth.setPasscodeDraft(replacement, approval), true);
  assert.equal(await auth.confirmPasscodeDraft(different), 'mismatch');
  assert.equal(await auth.verifyPasscode(initial), true);
  assert.equal(await auth.confirmPasscodeDraft(replacement), 'changed');
  assert.equal(await auth.verifyPasscode(replacement), true);
  assert.equal(auth.setPasscodeDraft(different, approval), false);
});

test('an approval belongs to the credential previously verified, not merely a valid PIN format', async () => {
  const ctx = device({ pin: initial });
  const approval = await ctx.auth.authorizePasscodeChange(initial);
  assert.ok(approval);
  assert.equal(ctx.auth.setPasscodeDraft(replacement, approval), true);
  ctx.updateStoredPin(different);
  assert.equal(await ctx.auth.confirmPasscodeDraft(replacement), 'restart');
  assert.equal(await ctx.auth.verifyPasscode(different), true);
});

test('confirmation reserves its one-use approval before asynchronous persistence', async () => {
  const ctx = device({ pin: initial });
  const { auth } = ctx;
  const approval = await auth.authorizePasscodeChange(initial);
  assert.ok(approval);
  assert.equal(auth.setPasscodeDraft(replacement, approval), true);
  const write = ctx.pauseWrite(auth.PASSCODE_KEY);
  const first = auth.confirmPasscodeDraft(replacement);
  await write.reached;
  const restaged = auth.setPasscodeDraft(different, approval);
  write.resume();
  assert.equal(await first, 'changed');
  assert.equal(restaged, false);
  assert.equal(await auth.confirmPasscodeDraft(different), 'restart');
  assert.equal(await auth.verifyPasscode(replacement), true);
});

test('drafts cannot commit after approval expiry, app background, cancellation, or deletion', async () => {
  for (const invalidate of [
    ctx => ctx.advance(10 * 60_000),
    ctx => { ctx.state('inactive'); ctx.state('active'); },
    ctx => ctx.auth.clearPasscodeDraft(),
    ctx => ctx.freeze(),
  ]) {
    const ctx = device({ pin: initial });
    const token = await ctx.auth.authorizePasscodeChange(initial);
    assert.ok(token);
    assert.equal(ctx.auth.setPasscodeDraft(replacement, token), true);
    invalidate(ctx);
    assert.equal(await ctx.auth.confirmPasscodeDraft(replacement), 'restart');
    assert.equal(await ctx.auth.verifyPasscode(initial), true);
  }
});

test('disable only clears protection after checking the current PIN on the device', async () => {
  const { auth } = device({ pin: initial });
  assert.equal(await auth.disableWalletProtection(different), false);
  assert.equal(await auth.verifyPasscode(initial), true);
  assert.equal(await auth.getBiometricsEnabled(), true);
  assert.equal(await auth.getAutoLockMode(), '1m');
  assert.equal(await auth.disableWalletProtection(initial), true);
  assert.equal(await auth.hasPasscode(), false);
  assert.equal(await auth.getBiometricsEnabled(), false);
  assert.equal(await auth.getAutoLockMode(), 'disabled');
});

test('removal revokes change approvals and stops if the verified credential has changed', async () => {
  const ctx = device({ pin: initial });
  const { auth } = ctx;
  const approval = await auth.authorizePasscodeChange(initial);
  assert.ok(approval);
  const write = ctx.pauseWrite(auth.BIOMETRICS_KEY);
  const removal = auth.disableWalletProtection(initial);
  await write.reached;
  const staged = auth.setPasscodeDraft(replacement, approval);
  ctx.updateStoredPin(different);
  write.resume();
  assert.equal(await removal, false);
  assert.equal(staged, false);
  assert.equal(await auth.verifyPasscode(different), true);
  assert.equal(await auth.getAutoLockMode(), '1m');
});

test('PIN setup returns only to supported onboarding or settings screens', () => {
  const { auth } = device();
  assert.equal(auth.passcodeReturnPath('/import-seed'), '/import-seed');
  assert.equal(auth.passcodeReturnPath('/import-private-key'), '/import-private-key');
  assert.equal(auth.passcodeReturnPath('/authentication-method'), '/authentication-method');
  const createWallet = '/create-wallet?wordCount=12&walletName=Cold%20storage';
  assert.equal(auth.passcodeReturnPath(createWallet), createWallet);
  assert.equal(auth.passcodeReturnPath('/settings'), '/import-wallet');
});
