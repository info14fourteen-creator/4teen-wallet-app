export async function firstUsableRoutes<T, U>(sources: (() => Promise<T[]>)[], validate: (routes: T[]) => U[]): Promise<U[]> {
  let empty = false;
  try {
    return await Promise.any(sources.map(async load => {
      const routes = validate(await load());
      if (routes.length) return routes;
      empty = true;
      throw new Error('No supported routes from this source.');
    }));
  } catch (error) {
    if (empty) return [];
    throw error;
  }
}

export function highestIndicativeOutput<T extends { expectedOutRaw: string }>(routes: T[]): T | null {
  let best: T | null = null;
  let highest = 0n;
  for (const route of routes) {
    const output = BigInt(route.expectedOutRaw);
    if (output > highest) {
      highest = output;
      best = route;
    }
  }
  return best;
}
