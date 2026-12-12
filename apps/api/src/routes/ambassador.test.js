const { readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const test = require('node:test');
const { TronWeb } = require('tronweb');

const wallet = 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR';
const slug = 'demo-ambassador';
const slugHash = TronWeb.sha3(slug);

function fixture() {
  const profile = { ambassador_wallet: wallet, slug: null, exists_on_chain: true, active: true, slug_hash: slugHash };
  const handlers = new Map();
  const writes = [];
  const requirements = {
    express: { Router: () => ({ get() {}, post: (path, ...args) => handlers.set(path, args.at(-1)) }) },
    '../db/pool': {},
    '../db/queries/ambassadorCabinet': {},
    '../db/queries/ambassadors': {
      getAmbassadorByWallet: async () => profile, getAmbassadorBySlug: async () => null,
      setAmbassadorSlug: async (...args) => { writes.push(args); return { slug: args[1] }; },
    },
    '../services/ambassador/controller': {},
    '../services/ambassador/reconcilePurchase': {},
    '../services/ambassador/sync': { syncAmbassador: async (address, options) => {
      assert.equal(address, wallet);
      assert.deepEqual(options, { confirmed: true });
      return { record: profile };
    } },
    '../services/ambassador/replayQueue': {},
    '../services/gasstation/gasStation': {},
    '../config/env': {},
    tronweb: { TronWeb },
  };
  const module = {};
  new Function('require', 'module', readFileSync(require.resolve('./ambassador'), 'utf8'))(key => {
    assert.ok(requirements[key], key);
    return requirements[key];
  }, module);
  async function complete(body) {
    let code = 200;
    const res = { status(value) { code = value; return this; }, json: result => ({ code, result }) };
    return handlers.get('/register-complete')({ body }, res);
  }
  return { complete, profile, writes };
}

test('only the name committed in the confirmed ambassador profile can be projected', async () => {
  const h = fixture();
  assert.equal((await h.complete({ wallet, slug: 'another-slug', slugHash })).code, 409);
  assert.equal((await h.complete({ wallet, slug: 'another-slug' })).code, 409);
  h.profile.slug_hash = null;
  assert.equal((await h.complete({ wallet, slug, slugHash })).code, 409);
  assert.deepEqual(h.writes, []);
  h.profile.slug_hash = slugHash;
  assert.equal((await h.complete({ wallet, slug, slugHash })).code, 200);
  assert.deepEqual(h.writes, [[wallet, slug, slugHash]]);
});
