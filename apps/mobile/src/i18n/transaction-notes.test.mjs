import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const languages = ['en', 'ru', 'uz', 'tr', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ar', 'hi', 'ja', 'zh-CN', 'ko'];
const privacyKey = 'Private, encrypted on this device. Not sent to the recipient or blockchain. Your recovery phrase does not restore notes.';
const require = createRequire(import.meta.url);
const modules = new Map();

// Execute the real dictionary imports/merge loops and translation function.
// Only native language persistence is unavailable (and unused) in these tests.
function loadModule(url) {
  if (modules.has(url.href)) return modules.get(url.href);
  assert.ok(existsSync(url), `Missing production module: ${url.pathname}`);
  const code = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  modules.set(url.href, module.exports);
  new Function('require', 'module', 'exports', code)(name => {
    if (name === '@react-native-async-storage/async-storage') {
      return {
        getItem: () => assert.fail('Translation must not read native storage'),
        setItem: () => assert.fail('Translation must not write native storage'),
      };
    }
    if (name.startsWith('.')) return loadModule(new URL(`${name}.ts`, url));
    return require(name);
  }, module, module.exports);
  return module.exports;
}

const { dictionaries } = loadModule(new URL('./dictionaries.ts', import.meta.url));
const { translateNow, getLanguageOptions } = loadModule(new URL('./index.tsx', import.meta.url));
const { OPERATION_NOTICE_COPY } = loadModule(new URL('./operation-notice-copy.ts', import.meta.url));
test('the complete standardized notice catalog reaches every supported locale with matching interpolation', () => {
  const placeholders = value => [...value.matchAll(/{{\s*\w+\s*}}/g)].map(([name]) => name).sort();
  for (const { code } of getLanguageOptions()) {
    for (const key of Object.keys(OPERATION_NOTICE_COPY.en)) {
      assert.ok(Object.hasOwn(dictionaries[code], key), `${code}: ${key}`);
      const translated = dictionaries[code][key];
      assert.ok(translated.trim(), `${code}: ${key}`);
      assert.deepEqual(placeholders(translated), placeholders(key), `${code}: ${key}`);
    }
  }
});
test('unfinished history cards distinguish swap, transfer, and the status action in every locale', () => {
  const keys = ['Unfinished swap', 'Unfinished transfer', 'Check status'];
  const missing = getLanguageOptions().flatMap(({ code }) => code === 'en' ? [] :
    keys.filter(key => !Object.hasOwn(dictionaries[code], key)).map(key => `${code}: ${key}`));
  assert.deepEqual(missing, []);
  for (const { code } of getLanguageOptions()) {
    const labels = keys.map(key => translateNow(key, undefined, code));
    assert.equal(new Set(labels).size, 3, code);
  }
});

test('the swap cancellation flow resolves all seven strings without a locale fallback', () => {
  const keys = [
    'Swap cancelled. The original rental remains for reconciliation.',
    'Swap cancelled.',
    'Swap stopped. Checking transactions already submitted.',
    'You can stop remaining steps. Already submitted transactions cannot be recalled.',
    'Keep waiting',
    'Swap cancelled. The original rental payment is recorded.',
    'The previous swap cannot be closed yet. Check its status first.',
  ];
  assert.equal(getLanguageOptions().length, 16);
  const missing = getLanguageOptions().flatMap(({ code }) =>
    keys.filter(key => !Object.hasOwn(dictionaries[code], key)).map(key => `${code}: ${key}`));
  assert.deepEqual(missing, []);
  for (const { code } of getLanguageOptions()) {
    const copy = keys.map(key => translateNow(key, undefined, code));
    if (code === 'en') assert.deepEqual(copy, keys);
    else copy.forEach((text, i) => {
      assert.ok(text.trim(), `${code}: ${keys[i]}`);
      assert.notEqual(text, keys[i], `${code}: ${keys[i]}`);
    });
    assert.equal(new Set(copy).size, keys.length, code);
  }
});

test('the alternative fee label is local in every app language', () => {
  for (const { code } of getLanguageOptions()) {
    const label = translateNow('Without rental', undefined, code);
    assert.ok(label.trim(), code);
    if (code !== 'en') assert.notEqual(label, 'Without rental', code);
  }
  assert.equal(translateNow('Without rental', undefined, 'ru'), 'Без аренды');
});

test('incoming transfers show the amount in all supported app languages', () => {
  const key = 'Received {{amount}}';
  for (const { code } of getLanguageOptions()) {
    const message = translateNow(key, { amount: '2.14 USDT' }, code);
    assert.ok(message.includes('2.14 USDT') && !message.includes('{{'), code);
    if (code !== 'en') assert.notEqual(message, 'Received 2.14 USDT', code);
  }
  assert.equal(translateNow(key, { amount: '2.14 USDT' }, 'ru'), 'Поступило 2.14 USDT');
});
test('operation success, failure, and pending notices are localized in every app language', () => {
  const keys = ['{{operation}} confirmed on TRON.', '{{operation}} failed on TRON.',
    'Confirmation is pending. Do not send another payment.', 'Continue in background',
    'Rental delivered. Reopen the original operation to continue.',
    'The paid rental could not be used. Check the original order.',
    'Operation: Send', 'Operation: Buy', 'Operation: Swap', 'Operation: Ambassador registration',
    'Operation: Ambassador withdrawal', 'Operation: Liquidity', 'Operation: Token approval'];
  keys.push('{{operation}} was not sent. Check the original rental order.',
    'You left the app. Reopen and confirm the operation again.',
    'Pending outgoing: {{amount}}', 'In block, awaiting finality: {{amount}}', 'Operation notifications',
    'No operation notifications yet.', 'Received {{amount}}',
    'Incoming transfer alerts', 'Get an alert when a transfer arrives, even when the app is closed.',
    'Wallet alerts', 'Get alerts for incoming transfers and confirmed or failed operations, even when the app is closed.',
    'Turn on alerts', 'Turn off alerts', 'Could not update incoming alerts.',
    'Incoming alerts are not available for this wallet.', 'Could not turn off incoming alerts. Check your connection and try again.');
  keys.push('Cancel operation', 'Operation canceled. Nothing else will be sent.',
    'This transaction was already signed or sent. It cannot be canceled. Check its status.',
    'We cannot verify the operation yet. Nothing was canceled. Check its status before trying again.',
    'Cancel this operation? Any confirmed token approval or rental payment will stay on the network.');
  const missing = [];
  for (const { code } of getLanguageOptions()) {
    if (code !== 'en') for (const key of keys)
      if (!Object.hasOwn(dictionaries[code], key)) missing.push(`${code}: ${key}`);
    const params = { operation: code === 'en' ? 'Ambassador withdrawal' :
      translateNow('Operation: Ambassador withdrawal', undefined, code) };
    const success = translateNow(keys[0], params, code);
    const failure = translateNow(keys[1], params, code);
    assert.notEqual(success, failure, code);
    assert.ok(success.includes(params.operation) && failure.includes(params.operation), code);
    assert.ok(!success.includes('{{') && !failure.includes('{{'), code);
    if (code !== 'en') assert.notEqual(success, `${params.operation} confirmed on TRON.`, code);
  }
  assert.deepEqual(missing, []);
});
test('the in-progress warning names the operation in every app language without English fallback', () => {
  const key = 'In progress: {{operation}}. Do not submit it again.';
  for (const { code } of getLanguageOptions()) {
    const labels = ['Send', 'Buy', 'Swap', 'Ambassador registration', 'Ambassador withdrawal', 'Liquidity'];
    if (code !== 'en') assert.ok(Object.hasOwn(dictionaries[code], key), code);
    for (const label of labels) {
      const operation = code === 'en' ? label : translateNow(`Operation: ${label}`, undefined, code);
      const message = translateNow(key, { operation }, code);
      assert.ok(message.includes(operation) && !message.includes('{{'), code);
      if (code !== 'en') assert.notEqual(message, `In progress: ${operation}. Do not submit it again.`, code);
    }
  }
});
test('publication copy preserves brands and uses linked buyers consistently', () => {
  for (const code of languages) {
    for (const brand of ['Telegram', 'Instagram', 'Facebook', 'YouTube', 'X']) {
      assert.equal(translateNow(brand, undefined, code), brand, code);
    }
    if (code !== 'en') assert.notEqual(translateNow('Linked buyers', undefined, code), 'Linked buyers', code);
  }
  const ambassador = readFileSync(new URL('../../app/ambassador-program.tsx', import.meta.url), 'utf8');
  assert.ok(ambassador.includes("title={t('Linked buyers')}"));
  assert.ok(!ambassador.includes("t('Bound buyers')"));
});
test('social action grammar preserves platform name in all locales', () => {
  for (const code of languages) {
    const label = translateNow('Open {{platform}}', { platform: 'Instagram' }, code);
    assert.ok(label.includes('Instagram'), code);
    assert.ok(!label.includes('{{'), code);
    if (code !== 'en') {
      assert.notEqual(label, 'Open Instagram', code);
      assert.notEqual(translateNow('Referral ID', undefined, code), 'Referral ID', code);
    }
  }
});
test('publication screens have translations across all sixteen locales', () => {
  const keys = ['WALLET ASSET', 'ASSETS', 'TRANSACTIONS', 'Send', 'Receive', 'History', 'More', 'Assets', 'Unknown', 'Personal note', 'SWAP', 'Read-only', 'Wallet assets', 'FROM', 'TO', 'Balance', 'Wallet', 'Manage Crypto', 'Review your wallet assets here. This page does not quote, connect to, or execute an exchange.', 'AIRDROP', 'ACTIVE WALLET', 'TAP TO SWITCH', 'SOCIAL AIRDROP', 'AVAILABLE', 'Amount', 'Received', 'Not received yet', 'CONNECT NOW', 'NOT LIVE', 'Rollout pending', 'OPEN INSTAGRAM', 'AMBASSADOR', 'Slug', 'ACTIVE', 'Level', 'Silver', 'Reward', '{{percent}}% reward tier', 'Current effective reward', 'Claimable', '{{amount}} TRX accrued', 'Claimable now', 'Claimed total', 'Pending', '{{amount}} SUN withdrawn', 'No replay rows'];
  const missing = [];
  for (const code of languages.filter(code => code !== 'en')) {
    for (const displayKey of keys) {
      const key = ({ TRANSACTIONS: 'Transactions', 'TAP TO SWITCH': 'tap to switch', 'OPEN INSTAGRAM': 'OPEN' })[displayKey] || displayKey;
      if (!Object.hasOwn(dictionaries[code], key)) missing.push(`${code}: ${key}`);
    }
  }
  assert.deepEqual(missing, []);
});
test('confirmation screenshots localize fee and search and preserve the token brand', () => {
  const { CONFIRMATION_COPY } = loadModule(new URL('./confirmation-copy.ts', import.meta.url));
  assert.deepEqual(Object.keys(CONFIRMATION_COPY).sort(), [...languages].sort());
  for (const code of languages) {
    for (const [key, value] of Object.entries(CONFIRMATION_COPY[code])) {
      assert.equal(typeof value, 'string', `${code}: ${key}`);
      assert.ok(value.trim(), `${code}: ${key}`);
      assert.equal(translateNow(key, undefined, code), code === 'en' ? key : value);
    }
    assert.ok(translateNow('BUY 4TEEN', undefined, code).includes('4TEEN'), code);
    for (const key of ['Transaction fee', 'crypto, address, wallet...', 'crypto, address, dapp...']) {
      if (code !== 'en') assert.notEqual(translateNow(key, undefined, code), key, `${code}: ${key}`);
    }
  }
});
test('Arabic fee ceiling isolates the LTR amount and token unit together', () => {
  assert.ok(translateNow('no more than {{amount}} TRX', { amount: '33.695' }, 'ar').includes('\u206633.695 TRX\u2069'));
});
test('visible confirmation labels have dictionary entries for every non-English locale', () => {
  const keys = ['CONFIRM', 'FROM', 'TO', 'APPROVE & SEND', 'TRANSFER REVIEW', 'Asset', 'Amount', 'TRX Available', 'REJECT', 'BUY', 'SELECTED WALLET', 'SELECTED', 'SPEND', 'RECEIVE', 'LOCK RELEASE', 'BUY REVIEW', 'Estimated Receive', 'Buy Value', 'Current Price', 'Lock Release'];
  const missing = [];
  for (const code of languages.filter(code => code !== 'en')) {
    for (const key of keys) {
      if (!Object.hasOwn(dictionaries[code], key)) missing.push(`${code}: ${key}`);
    }
    if (translateNow('TO', undefined, code) === 'TO') missing.push(`${code}: untranslated recipient`);
  }
  assert.deepEqual(missing, []);
});
test('transaction fee ceiling is localized with its amount in all languages', () => {
  const key = 'no more than {{amount}} TRX';
  for (const { code } of getLanguageOptions()) {
    const value = translateNow(key, { amount: '12.34' }, code);
    assert.ok(value.includes('12.34'), code);
    assert.ok(value.includes('TRX'), code);
    assert.ok(!value.includes('{{'), code);
    if (code !== 'en') assert.notEqual(value, 'no more than 12.34 TRX', code);
  }
});
const loadSlices = () => loadModule(new URL('./transaction-notes-slices.ts', import.meta.url));

function usedKeys() {
  const keys = new Set();
  function addArgument(node) {
    if (ts.isStringLiteralLike(node)) keys.add(node.text);
    else if (ts.isConditionalExpression(node)) {
      addArgument(node.whenTrue);
      addArgument(node.whenFalse);
    } else assert.fail(`Uncovered dynamic translation key: ${node.getText()}`);
  }
  function visitCalls(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
      addArgument(node.arguments[0]);
    }
    ts.forEachChild(node, visitCalls);
  }
  for (const file of ['transaction-card.tsx', 'history-note.tsx', 'use-transaction-card.ts']) {
    const url = new URL(`../features/transaction-notes/${file}`, import.meta.url);
    visitCalls(ts.createSourceFile(file, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true));
  }
  for (const file of ['wallet.tsx', 'token-details.tsx']) {
    const url = new URL(`../../app/${file}`, import.meta.url);
    const source = ts.createSourceFile(file, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
    let statuses = 0;
    function visit(node) {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'statusLabel') {
        statuses++;
        visitCalls(node.initializer);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.ok(statuses > 0, `Missing card status input in ${file}`);
  }
  return keys;
}

const requiredKeys = usedKeys();

test('every note/card/action/status key resolves from each actual locale dictionary without fallback', () => {
  assert.deepEqual(getLanguageOptions().map(option => option.code).sort(), [...languages].sort());
  for (const language of languages) {
    if (language === 'en') {
      for (const key of requiredKeys) assert.equal(translateNow(key, undefined, language), key);
      continue;
    }
    assert.ok(dictionaries[language], `Missing ${language} dictionary`);
    for (const key of requiredKeys) {
      assert.ok(Object.hasOwn(dictionaries[language], key), `Missing ${language}: ${key}`);
      const value = dictionaries[language][key];
      assert.equal(typeof value, 'string', `${language}: ${key}`);
      assert.ok(value.trim(), `Empty ${language}: ${key}`);
      assert.equal(translateNow(key, undefined, language), value, `Wrong translation for ${language}: ${key}`);
      assert.equal(value, value.trim(), `Untrimmed ${language}: ${key}`);
      assert.notEqual(value, key, `English fallback in ${language}: ${key}`);
    }
  }
});

test('exported slices cover note-specific copy in all sixteen locales', () => {
  const { TRANSACTION_NOTES_KEYS, TRANSACTION_NOTES_LOCALIZED_KEYS, TRANSACTION_NOTES_SLICES } = loadSlices();
  assert.deepEqual([...TRANSACTION_NOTES_KEYS].sort(), [...requiredKeys].sort());
  assert.equal(new Set(TRANSACTION_NOTES_KEYS).size, TRANSACTION_NOTES_KEYS.length, 'Duplicate keys');
  assert.equal(new Set(TRANSACTION_NOTES_LOCALIZED_KEYS).size, TRANSACTION_NOTES_LOCALIZED_KEYS.length, 'Duplicate localized keys');
  assert.deepEqual(Object.keys(TRANSACTION_NOTES_SLICES).sort(), [...languages].sort());
  for (const language of languages) {
    const slice = TRANSACTION_NOTES_SLICES[language];
    const expected = language === 'en' || language === 'ru' ? requiredKeys : TRANSACTION_NOTES_LOCALIZED_KEYS;
    assert.deepEqual(Object.keys(slice).sort(), [...expected].sort(), `${language} key coverage`);
    for (const key of expected) {
      assert.equal(typeof slice[key], 'string', `Missing ${language}: ${key}`);
      assert.ok(slice[key].trim(), `Empty ${language}: ${key}`);
      if (language === 'en') assert.equal(slice[key], key);
      else assert.equal(dictionaries[language][key], slice[key], `Slice not integrated for ${language}: ${key}`);
    }
  }
});

test('Russian note heading and add/edit actions use the requested personal-note terminology', () => {
  for (const [key, expected] of [
    ['Personal note', 'Личная заметка'],
    ['Add note', 'Добавить заметку'],
    ['Edit note', 'Изменить заметку'],
  ]) assert.equal(translateNow(key, undefined, 'ru'), expected);
});

test('privacy copy retains local encryption, recipient/blockchain exclusion and no recovery-phrase restore', () => {
  assert.ok(requiredKeys.has(privacyKey), 'The card must display the privacy warning');
  assert.equal(translateNow(privacyKey, undefined, 'en'), privacyKey);
  assert.equal(
    translateNow(privacyKey, undefined, 'ru'),
    'Личная заметка хранится в зашифрованном виде только на этом устройстве. Она не отправляется получателю или в блокчейн. Фраза восстановления не восстанавливает заметки.',
  );
  for (const language of languages) {
    if (language === 'en') continue;
    assert.ok(Object.hasOwn(dictionaries[language], privacyKey), `Missing ${language} privacy warning`);
    assert.ok(Object.hasOwn(dictionaries[language], 'Only on this device'), `Missing ${language} device notice`);
  }
});
