export type WalletSlideKind = 'wallet' | 'protocol' | 'buy' | 'swap';

export function accessibleWalletSlides<T extends { id: WalletSlideKind }>(
  cards: readonly T[],
  capabilities: Record<Exclude<WalletSlideKind, 'wallet'>, boolean>,
): T[] {
  return cards.filter(card => card.id === 'wallet' || capabilities[card.id]);
}

export function walletSlideAtOffset(offset: number, pageWidth: number, count: number) {
  return pageWidth > 0 ? Math.max(0, Math.min(count - 1, Math.round(offset / pageWidth))) : 0;
}

export function nextWalletSlide(current: number, count: number) {
  return count > 0 ? (current + 1) % count : 0;
}

// The outer two pages are copies of the opposite end. After reaching a
// copy, jump to its identical real page without animation.
export function walletLoopPosition(offset: number, pageWidth: number, count: number) {
  if (count < 2 || pageWidth <= 0) return { activeIndex: 0, resetPage: null };
  const page = walletSlideAtOffset(offset, pageWidth, count + 2);
  const settled = Math.abs(offset - page * pageWidth) < 1;
  if (page === 0) return { activeIndex: count - 1, resetPage: settled ? count : null };
  if (page === count + 1) return { activeIndex: 0, resetPage: settled ? 1 : null };
  return { activeIndex: page - 1, resetPage: null };
}
