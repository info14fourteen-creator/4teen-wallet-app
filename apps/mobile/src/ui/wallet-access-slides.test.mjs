import test from 'node:test';
import assert from 'node:assert/strict';
import * as slides from './wallet-access-slides.ts';
const { accessibleWalletSlides, walletSlideAtOffset, nextWalletSlide, walletLoopPosition } = slides;

const cards = ['wallet', 'protocol', 'buy', 'swap'].map(id => ({ id }));

test('iOS wallet access keeps informational and swap pages without advertising native BUY', () => {
  assert.deepEqual(
    accessibleWalletSlides(cards, { protocol: true, buy: false, swap: true }).map(card => card.id),
    ['wallet', 'protocol', 'swap'],
  );
});

test('Android keeps all available pages', () => {
  assert.deepEqual(accessibleWalletSlides(cards, { protocol: true, buy: true, swap: true }), cards);
});

test('visible page follows the measured width and clamps overscroll', () => {
  assert.equal(walletSlideAtOffset(387, 192, 5), 2);
  assert.equal(walletSlideAtOffset(-20, 192, 5), 0);
  assert.equal(walletSlideAtOffset(2000, 192, 5), 4);
});

test('automatic paging advances once and wraps after the last real page', () => {
  assert.equal(nextWalletSlide(2, 4), 3);
  assert.equal(nextWalletSlide(3, 4), 0);
  assert.equal(nextWalletSlide(0, 1), 0);
});

test('swiping right of the last page wraps to the first without exposing an empty page', () => {
  assert.deepEqual(walletLoopPosition(5 * 192, 192, 4), { activeIndex: 0, resetPage: 1 });
});

test('swiping left of the first page wraps to the last', () => {
  assert.deepEqual(walletLoopPosition(0, 192, 4), { activeIndex: 3, resetPage: 4 });
});

test('a moving carousel updates its indicator but never jumps early', () => {
  assert.deepEqual(walletLoopPosition(4.8 * 192, 192, 4), { activeIndex: 0, resetPage: null });
  assert.deepEqual(walletLoopPosition(3 * 192, 192, 4), { activeIndex: 2, resetPage: null });
});
