import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { TronWeb } from 'tronweb';

const code = ts.transpileModule(readFileSync(new URL('./ambassador.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;
const wallet = { id: 'test-wallet', address: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', kind: 'private-key' };
const slug = 'test-ambassador';
const hash = 'b'.repeat(64);

function fixture() {
  const state = { exists: false, hash: null, appBusy: false, backendSlug: '', backendDown: false, paymentCalls: 0 };
  const storage = new Map();
  const posts = [];
  class FakeTronWeb {
    static sha3 = TronWeb.sha3;
    setAddress() {}
    transactionBuilder = { triggerConstantContract: async () => ({ constant_result: [state.exists ? '01' : '00'] }) };
    async contract() {
      const read = value => () => ({ call: async () => value });
      return {
        ambassadorExists: read({ 0: state.exists }), ambassadorActive: read({ 0: state.exists }),
        getDashboardCore: read([state.exists, state.exists]),
        getDashboardStats: read([]), getDashboardProfile: read([]), getAmbassadorLevelProgress: read([]),
        isSlugTaken: read([false]),
      };
    }
  }
  const deps = {
    tronweb: { TronWeb: FakeTronWeb },
    '../privacy/async-storage': {
      getItem: async key => storage.get(key) ?? null,
      setItem: async (key, value) => storage.set(key, value),
      removeItem: async key => storage.delete(key),
    },
    '../config/tron': { FOURTEEN_API_BASE_URL: 'https://api.invalid', buildTrongridHeaders: () => ({}) },
    '../i18n': { translateNow: text => text },
    './tron/api': {},
    './wallet/resources': {},
    './wallet/import': { normalizePrivateKey: key => key, isValidPrivateKey: key => Boolean(key) },
    './wallet/storage': { getActiveWallet: async () => wallet, getWalletSecret: async () => ({ privateKey: 'fixture' }) },
    './wallet/contract-operation': { executeContractOperation: async () => {
      state.paymentCalls++;
      state.hash = hash;
      throw new Error('confirmation pending');
    } },
    './wallet/operation-ledger': { readOperationLedger: async () => null },
    './wallet/recorded-transfer': { getRecordedTransfer: async () => state.hash ? { txId: state.hash } : null },
    './wallet/approved-operation': { isApprovedOperationActive: () => state.appBusy },
  };
  const response = (body, ok = true) => ({ ok, status: ok ? 200 : 503, json: async () => body });
  const fetch = async (url, options) => {
    if (url.includes('slug/check')) return response({ available: true });
    if (url.endsWith('register-complete')) {
      const body = JSON.parse(options.body);
      posts.push(body);
      if (state.backendDown) return response({ ok: false }, false);
      assert.equal(state.exists, true);
      assert.equal(body.slugHash, TronWeb.sha3(body.slug));
      assert.equal(body.wallet, wallet.address);
      state.backendSlug = body.slug;
      return response({ ok: true, result: { slug: body.slug } });
    }
    assert.match(url, /\/ambassador\/cabinet\//);
    return response({ ok: true, result: { profile: { wallet: wallet.address, slug: state.backendSlug },
      summary: { slug: state.backendSlug, active: true } } });
  };
  const api = {};
  new Function('require', 'exports', 'fetch', code)(name => {
    assert.ok(deps[name], name);
    return deps[name];
  }, api, fetch);
  return { state, api, posts, storage };
}

test('registration remains pending after the confirmation screen exits and does not allow a second rental', async () => {
  const { api, state, posts } = fixture();
  state.appBusy = true;
  assert.equal((await api.loadAmbassadorScreenSnapshot()).status, 'pending');
  state.appBusy = false;
  await assert.rejects(api.registerAmbassador(slug), /confirmation pending/);
  assert.equal((await api.loadAmbassadorScreenSnapshot()).status, 'pending');
  await assert.rejects(api.estimateAmbassadorRegistration(slug), /Confirmation is pending/);
  assert.equal(state.paymentCalls, 1);
  assert.equal(posts.length, 0);
});

test('a backgrounded registration recovers its original slug and retries an unavailable backend without another payment', async () => {
  const { api, state, posts } = fixture();
  await assert.rejects(api.registerAmbassador(slug), /confirmation pending/);
  state.exists = true;
  state.backendDown = true;
  const unlinked = await api.loadAmbassadorScreenSnapshot();
  assert.equal(unlinked.status, 'cabinet');
  assert.equal(unlinked.profile.slug, '');
  state.backendDown = false;
  const linked = await api.loadAmbassadorScreenSnapshot();
  assert.equal(linked.profile.slug, slug);
  assert.equal(linked.profile.referralLink, `https://4teen.me/?r=${slug}`);
  assert.deepEqual(posts.map(post => post.slug), [slug, slug]);
  assert.equal(state.paymentCalls, 1);
});
