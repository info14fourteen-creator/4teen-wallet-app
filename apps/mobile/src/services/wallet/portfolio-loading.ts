export async function mapWalletsWithLimit<T, R>(wallets: T[], load: (wallet: T) => Promise<R>, limit: number): Promise<R[]> {
  const results = new Array<R>(wallets.length);
  let next = 0;
  const worker = async () => {
    while (next < wallets.length) {
      const index = next++;
      results[index] = await load(wallets[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(wallets.length, Math.max(1, Math.floor(limit))) }, worker));
  return results;
}
