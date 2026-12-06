import { describe, it, expect, vi } from 'vitest';
import { lazyEntriesUrl, fetchLazyEntries, warmUpLazyEntries } from '../src/warmup.js';

const jsonResponse = (body, ok = true) => ({ ok, json: async () => body });

// A page whose import() calls are recorded, and a dev server that reveals more
// entries once the ones it already listed have been loaded.
function createWarmupWorld({ rounds, failing = [] }) {
  const imported = [];
  const page = {
    evaluate: vi.fn(async (_fn, entry) => {
      imported.push(entry);
      if (failing.includes(entry)) throw new Error(`Failed to fetch dynamically imported module: ${entry}\n    at eval`);
      return null;
    }),
  };
  let call = 0;
  const fetchImpl = vi.fn(async () => {
    const known = rounds.slice(0, Math.min(call, rounds.length - 1) + 1).flat();
    call += 1;
    return jsonResponse({ entries: known });
  });
  return { page, fetchImpl, imported };
}

describe('lazyEntriesUrl', () => {
  it('sits at the root of an app served from /', () => {
    expect(lazyEntriesUrl('http://localhost:5173')).toBe('http://localhost:5173/__twd/lazy-entries');
    expect(lazyEntriesUrl('http://localhost:5173/')).toBe('http://localhost:5173/__twd/lazy-entries');
  });

  it('sits under the base path, with or without its trailing slash', () => {
    expect(lazyEntriesUrl('http://localhost:5173/admin/')).toBe('http://localhost:5173/admin/__twd/lazy-entries');
    expect(lazyEntriesUrl('http://localhost:5173/admin')).toBe('http://localhost:5173/admin/__twd/lazy-entries');
  });
});

describe('fetchLazyEntries', () => {
  it('returns the entries the dev server lists', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ entries: ['/src/pages/orders.tsx'] }));

    expect(await fetchLazyEntries('http://localhost:5173/__twd/lazy-entries', fetchImpl))
      .toEqual(['/src/pages/orders.tsx']);
    expect(fetchImpl).toHaveBeenCalledWith('http://localhost:5173/__twd/lazy-entries');
  });

  it('returns null when the endpoint does not exist', async () => {
    expect(await fetchLazyEntries('http://x/', async () => jsonResponse({}, false))).toBeNull();
  });

  // A dev server without the endpoint answers any path with index.html.
  it('returns null when the response is not JSON', async () => {
    const html = { ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } };

    expect(await fetchLazyEntries('http://x/', async () => html)).toBeNull();
  });

  it('returns null when the JSON is not a list of entries', async () => {
    expect(await fetchLazyEntries('http://x/', async () => jsonResponse({ entries: 'nope' }))).toBeNull();
    expect(await fetchLazyEntries('http://x/', async () => jsonResponse(['/src/a.ts']))).toBeNull();
  });

  it('returns null when the request fails', async () => {
    const down = async () => { throw new Error('ECONNREFUSED'); };

    expect(await fetchLazyEntries('http://x/', down)).toBeNull();
  });

  // The page imports whatever is listed, so only paths on its own origin pass.
  it('keeps only entries that are paths on the app origin', async () => {
    const fetchImpl = async () => jsonResponse({
      entries: ['/src/a.tsx', 'https://elsewhere.test/x.js', '//elsewhere.test/x.js', 42, '/@fs/outside/b.tsx'],
    });

    expect(await fetchLazyEntries('http://x/', fetchImpl)).toEqual(['/src/a.tsx', '/@fs/outside/b.tsx']);
  });
});

describe('warmUpLazyEntries', () => {
  it('imports each listed entry in the page, one after another', async () => {
    const { page, fetchImpl, imported } = createWarmupWorld({ rounds: [['/src/a.tsx', '/src/b.tsx']] });

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(imported).toEqual(['/src/a.tsx', '/src/b.tsx']);
    expect(result).toEqual({ available: true, entries: 2, rounds: 1, failed: [] });
  });

  it('asks again after each round, because loading a page reveals what is lazy inside it', async () => {
    const { page, fetchImpl, imported } = createWarmupWorld({
      rounds: [['/src/pages/orders.tsx'], ['/src/tabs/notes.tsx'], ['/src/tabs/preview.tsx']],
    });

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(imported).toEqual(['/src/pages/orders.tsx', '/src/tabs/notes.tsx', '/src/tabs/preview.tsx']);
    expect(result).toMatchObject({ entries: 3, rounds: 3 });
  });

  it('never imports the same entry twice', async () => {
    const { page, fetchImpl, imported } = createWarmupWorld({ rounds: [['/src/a.tsx'], ['/src/b.tsx']] });

    await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(imported).toEqual(['/src/a.tsx', '/src/b.tsx']);
  });

  it('asks the endpoint under the app url', async () => {
    const { page, fetchImpl } = createWarmupWorld({ rounds: [[]] });

    await warmUpLazyEntries({ page, url: 'http://localhost:5173/admin/', fetchImpl });

    expect(fetchImpl).toHaveBeenCalledWith('http://localhost:5173/admin/__twd/lazy-entries');
  });

  it('reports nothing to warm up when the app has no lazy entries', async () => {
    const { page, fetchImpl } = createWarmupWorld({ rounds: [[]] });

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(result).toEqual({ available: true, entries: 0, rounds: 0, failed: [] });
    expect(page.evaluate).not.toHaveBeenCalled();
  });

  it('says the list is unavailable when the dev server does not serve it', async () => {
    const page = { evaluate: vi.fn() };

    const result = await warmUpLazyEntries({
      page, url: 'http://localhost:5173', fetchImpl: async () => jsonResponse({}, false),
    });

    expect(result).toEqual({ available: false, entries: 0, rounds: 0, failed: [] });
    expect(page.evaluate).not.toHaveBeenCalled();
  });

  it('keeps going when an entry cannot be loaded, and names it with one line of the error', async () => {
    const { page, fetchImpl, imported } = createWarmupWorld({
      rounds: [['/src/a.tsx', '/src/broken.tsx', '/src/c.tsx']], failing: ['/src/broken.tsx'],
    });

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(imported).toEqual(['/src/a.tsx', '/src/broken.tsx', '/src/c.tsx']);
    expect(result.entries).toBe(3);
    expect(result.failed).toEqual([{
      entry: '/src/broken.tsx',
      message: 'Failed to fetch dynamically imported module: /src/broken.tsx',
    }]);
  });

  it('stops after maxRounds even if the server keeps listing new entries', async () => {
    let next = 0;
    const fetchImpl = async () => jsonResponse({ entries: [`/src/endless-${next++}.tsx`] });
    const page = { evaluate: vi.fn(async () => null) };

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl, maxRounds: 3 });

    expect(result.rounds).toBe(3);
    expect(page.evaluate).toHaveBeenCalledTimes(3);
  });

  it('keeps what it warmed if the list stops being available mid-way', async () => {
    let call = 0;
    const fetchImpl = async () => (call++ === 0 ? jsonResponse({ entries: ['/src/a.tsx'] }) : jsonResponse({}, false));
    const page = { evaluate: vi.fn(async () => null) };

    const result = await warmUpLazyEntries({ page, url: 'http://localhost:5173', fetchImpl });

    expect(result).toEqual({ available: true, entries: 1, rounds: 1, failed: [] });
  });
});
