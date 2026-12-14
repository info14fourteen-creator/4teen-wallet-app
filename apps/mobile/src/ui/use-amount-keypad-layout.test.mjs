import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const layout = (y, height) => ({ nativeEvent: { layout: { y, height } } });
const scroll = y => ({ nativeEvent: { contentOffset: { y } } });

function harness() {
  const url = new URL('./use-amount-keypad-layout.ts', import.meta.url);
  assert.ok(existsSync(url), 'the shared keypad layout hook must exist');
  const code = ts.transpileModule(readFileSync(url, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const slots = [], moves = [], frames = new Map();
  let cursor = 0;
  const react = {
    useRef(initial) { const i = cursor++; return slots[i] ??= { current: initial }; },
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useCallback(fn) { return fn; },
    useEffect(run, deps) {
      const i = cursor++;
      if (slots[i] && deps.every((value, j) => Object.is(value, slots[i].deps[j]))) return;
      slots[i]?.cleanup?.();
      slots[i] = { deps, cleanup: run() };
    },
  };
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', code)(
    name => { assert.equal(name, 'react'); return react; }, exports,
    run => { const key = Symbol(); frames.set(key, run); return key; }, key => frames.delete(key),
  );
  return {
    render(visible) {
      cursor = 0;
      const hook = exports.useAmountKeypadLayout(visible);
      hook.scrollProps.innerRef({ scrollTo: options => moves.push(options) });
      return hook;
    },
    flush() {
      for (const [key, run] of frames) {
        frames.delete(key);
        run();
      }
    },
    moves,
  };
}

test('opening the in-app keypad reveals the actual amount field after the scroll viewport shrinks', () => {
  const h = harness();
  const closed = h.render(false);
  closed.scrollProps.onLayout(layout(0, 670));
  closed.onAmountSectionLayout(layout(480, 126));
  closed.onAmountFieldLayout(layout(24, 55));
  const opening = h.render(true);
  h.flush();
  assert.deepEqual(h.moves, [], 'the amount was initially visible');
  opening.scrollProps.onLayout(layout(0, 245));
  h.render(true);
  h.flush();
  assert.deepEqual(h.moves, [{ y: 326, animated: false }]);
});

test('a late IME resize or moved amount section uses fresh geometry; dismissal cancels a queued reveal', () => {
  const h = harness();
  const initial = h.render(false);
  initial.scrollProps.onLayout(layout(0, 160));
  initial.onAmountSectionLayout(layout(410, 100));
  initial.onAmountFieldLayout(layout(20, 54));
  const opened = h.render(true);
  assert.equal(opened.scrollProps.enableResetScrollToCoords, false);
  h.flush();
  assert.deepEqual(h.moves, [{ y: 336, animated: false }]);
  opened.scrollProps.onScroll(scroll(336));
  opened.onAmountSectionLayout(layout(180, 100));
  opened.scrollProps.onLayout(layout(0, 330));
  h.render(true);
  h.flush();
  assert.deepEqual(h.moves.at(-1), { y: 188, animated: false });
  opened.onAmountSectionLayout(layout(240, 100));
  h.render(true);
  h.render(false);
  h.flush();
  assert.equal(h.moves.length, 2);
});
