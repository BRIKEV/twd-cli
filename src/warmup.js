// Warm-up: load the app's lazy screens before the tests, so the dev server
// compiles each one then and not during the first test that visits it.
//
// A dev server transforms a module the first time it is requested. On a small
// CI runner, a lazy screen with a few hundred modules behind it takes longer
// to compile than the 3s a test waits for its first request, so the first test
// to visit each screen times out while every other test takes a fraction of a
// second.
//
// Nobody lists the screens. The twd() Vite plugin serves the dynamic imports
// it has seen at <app url>/__twd/lazy-entries, and that path and its
// { entries: string[] } response are a contract with twd-js.

export const LAZY_ENTRIES_PATH = '__twd/lazy-entries';

// Enough for pages inside pages inside pages. A server that still lists new
// entries after this many rounds is not converging, and the run must start.
const MAX_ROUNDS = 10;

export function lazyEntriesUrl(appUrl) {
  return new URL(LAZY_ENTRIES_PATH, appUrl.endsWith('/') ? appUrl : `${appUrl}/`).href;
}

// The page imports whatever comes back, so only paths on its own origin pass:
// "/src/a.tsx" does, "https://..." and "//host/..." do not.
const isOwnPath = (entry) => typeof entry === 'string' && entry.startsWith('/') && !entry.startsWith('//');

/**
 * The lazy entries the dev server knows about so far, or null when it does not
 * serve the list: an older twd-js, no twd() plugin, or a server that is not
 * Vite. Such a server usually answers with index.html, which is why a
 * response that is not the expected JSON counts as "no list" and not an error.
 */
export async function fetchLazyEntries(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url);
    if (!response.ok) return null;
    const body = await response.json();
    return Array.isArray(body?.entries) ? body.entries.filter(isOwnPath) : null;
  } catch {
    return null;
  }
}

// Runs in the page. Resolves once the module and everything it imports
// statically has loaded, which is when the server has compiled them all.
const importEntry = (modulePath) => import(modulePath).then(() => null);

const firstLine = (error) => String(error?.message ?? error).split('\n')[0];

/**
 * Imports every lazy entry in the page, one after another, and asks the
 * server again after each round: loading a lazy page is what makes the server
 * compile it and find the lazy tabs inside. Stops when a round finds nothing
 * new.
 *
 * An entry that fails to load is recorded and skipped. A warm-up exists to
 * make the run reliable, so it must never be the reason a run fails.
 */
export async function warmUpLazyEntries({ page, url, fetchImpl = fetch, maxRounds = MAX_ROUNDS }) {
  const endpoint = lazyEntriesUrl(url);
  const warmed = new Set();
  const failed = [];
  let rounds = 0;

  while (rounds < maxRounds) {
    const known = await fetchLazyEntries(endpoint, fetchImpl);
    if (known === null) {
      if (rounds === 0) return { available: false, entries: 0, rounds: 0, failed };
      break;
    }
    const pending = known.filter((entry) => !warmed.has(entry));
    if (pending.length === 0) break;

    rounds += 1;
    for (const entry of pending) {
      warmed.add(entry);
      try {
        await page.evaluate(importEntry, entry);
      } catch (error) {
        failed.push({ entry, message: firstLine(error) });
      }
    }
  }

  return { available: true, entries: warmed.size, rounds, failed };
}
