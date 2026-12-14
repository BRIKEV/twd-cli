// --memory: the app's JS heap across the run. One source for every number,
// performance.memory.usedJSHeapSize, read with Chrome's precise flag on.

export const MEMORY_FILE = 'memory.json';
export const MEMORY_SCHEMA_VERSION = 1;
export const PRECISE_MEMORY_ARG = '--enable-precise-memory-info';

// Provisional, to be calibrated on real apps.
export const GROWTH_RULE = {
  minChunks: 3,
  minGrowthBytes: 5 * 1024 * 1024,
  minGrowthRatio: 0.25,
  minRisingShare: 2 / 3,
  // A rise this many times the median rise is a jump, otherwise growth is steady.
  // A steady leak's largest rise measured 1.5-2x its median, a localized one 27x.
  jumpFactor: 4,
};

// Chunks listed in the console before it condenses; memory.json keeps them all.
export const MAX_LISTED_CHUNKS = 6;

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export function withPreciseMemoryArg(args = []) {
  return args.includes(PRECISE_MEMORY_ARG) ? args : [...args, PRECISE_MEMORY_ARG];
}

// Runs in the page.
function readHeap() {
  const memory = performance.memory;
  return memory ? { bytes: memory.usedJSHeapSize, at: performance.now() } : null;
}

// Heap after a forced GC, or null when the browser has no performance.memory.
export async function settledHeap(page, cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  return page.evaluate(readHeap);
}

export function createMemoryTracker() {
  let baseline = null;
  const chunks = [];
  const perTest = [];
  let peak = null;
  let position = 0;

  const consider = (bytes, at, test) => {
    if (typeof bytes !== 'number') return;
    if (!peak || bytes > peak.bytes) {
      peak = { bytes, test, atMs: baseline && typeof at === 'number' ? Math.round(at - baseline.at) : null };
    }
  };

  return {
    get available() {
      return baseline !== null;
    },
    setBaseline(sample) {
      baseline = sample;
      if (sample) consider(sample.bytes, sample.at, null);
    },
    // heapSamples: [{ test, start, end }] from the in-page callbacks.
    addChunk({ tests, heapSamples = [], settled }) {
      const from = position + 1;
      position += tests.length;
      for (const s of heapSamples) {
        perTest.push({ test: s.test, startBytes: s.start?.bytes ?? null, endBytes: s.end?.bytes ?? null });
        if (s.start) consider(s.start.bytes, s.start.at, s.test);
        if (s.end) consider(s.end.bytes, s.end.at, s.test);
      }
      if (settled) {
        chunks.push({ index: chunks.length + 1, from, to: position, tests, retainedBytes: settled.bytes });
      }
    },
    snapshot() {
      return { baseline: baseline?.bytes ?? null, chunks: [...chunks], perTest: [...perTest], peak };
    },
  };
}

// "growing" needs the retained heap to rise from the first chunk to the last
// by the threshold, rising in most steps. The first chunk is the reference
// rather than the baseline: it includes loading the code of the first screens.
export function judgeMemory({ baseline, chunks }, rule = GROWTH_RULE) {
  const none = { risingFromChunk: null, growthPattern: null };
  if (baseline === null) return { verdict: 'unavailable', ...none };
  if (chunks.length < rule.minChunks) return { verdict: 'insufficient-data', ...none };

  const values = chunks.map((c) => c.retainedBytes);
  const first = values[0];
  const last = values[values.length - 1];
  const threshold = Math.max(rule.minGrowthBytes, rule.minGrowthRatio * first);
  const steps = values.length - 1;
  let rising = 0;
  for (let i = 1; i < values.length; i++) if (values[i] > values[i - 1]) rising++;

  if (last - first < threshold || rising / steps < rule.minRisingShare) {
    return { verdict: 'stable', ...none };
  }
  // The chunk whose tests added the most, when it stands out. A steady leak has
  // rises of about the same size, so the largest one is noise: mark the start.
  let largest = 1;
  for (let i = 2; i < values.length; i++) {
    if (values[i] - values[i - 1] > values[largest] - values[largest - 1]) largest = i;
  }
  const rises = values.slice(1).map((v, i) => v - values[i]).filter((d) => d > 0);
  const jump = values[largest] - values[largest - 1] >= rule.jumpFactor * median(rises);
  return jump
    ? { verdict: 'growing', risingFromChunk: chunks[largest].index, growthPattern: 'jump' }
    : { verdict: 'growing', risingFromChunk: chunks[0].index, growthPattern: 'steady' };
}

export function buildMemoryReport(snapshot, { outcome = 'completed' } = {}) {
  const { baseline, chunks, perTest, peak } = snapshot;
  const { verdict, risingFromChunk, growthPattern } = judgeMemory(snapshot);
  const final = chunks.length > 0 ? chunks[chunks.length - 1].retainedBytes : baseline;
  return {
    schemaVersion: MEMORY_SCHEMA_VERSION,
    outcome,
    source: 'performance.memory.usedJSHeapSize',
    unit: 'bytes',
    verdict,
    rule: GROWTH_RULE,
    baseline,
    highestSampled: peak,
    final,
    retainedDelta: baseline !== null && final !== null ? final - baseline : null,
    risingFromChunk,
    growthPattern,
    chunks,
    perTest,
  };
}

const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
const signedMb = (bytes) => `${bytes >= 0 ? '+' : '-'}${mb(Math.abs(bytes))}`;

const VERDICT_LABEL = {
  stable: '✓ stable',
  growing: '⚠ retained memory growing',
  'insufficient-data': `not enough chunks to judge the trend (needs ${GROWTH_RULE.minChunks})`,
};

export function formatMemoryBlock(report) {
  if (!report) return [];
  if (report.verdict === 'unavailable') {
    return ['  Memory: not available (this browser has no performance.memory)'];
  }
  const lines = [`  Memory: ${VERDICT_LABEL[report.verdict]}`];
  lines.push(`    At start              ${mb(report.baseline)}`);
  if (report.highestSampled) {
    const during = report.highestSampled.test ? `  (during "${report.highestSampled.test}")` : '';
    lines.push(`    Highest sampled       ${mb(report.highestSampled.bytes)}${during}`);
  }
  lines.push(`    At end (after GC)     ${mb(report.final)}  ${signedMb(report.retainedDelta)}`);
  if (report.verdict === 'growing') lines.push('', ...formatChunkList(report));
  if (report.outcome === 'interrupted') lines.push('    (partial: the run was interrupted)');
  return lines;
}

// First chunk, the one before the marker, the marker and the last.
function listedChunks(chunks, marked) {
  if (chunks.length <= MAX_LISTED_CHUNKS) return chunks;
  const at = chunks.findIndex((c) => c.index === marked);
  const keep = new Set([0, at - 1, at, chunks.length - 1].filter((i) => i >= 0));
  return chunks.filter((_, i) => keep.has(i));
}

function formatChunkList(report) {
  const { chunks, risingFromChunk } = report;
  const steady = report.growthPattern === 'steady';
  const lines = [steady
    ? '    Retained after each chunk of tests (after GC), rising steadily from the start:'
    : '    Retained after each chunk of tests (after GC), the largest rise is marked:'];
  const label = (c) => `tests ${c.from}-${c.to}`;
  const width = Math.max(...chunks.map((c) => label(c).length));
  const shown = listedChunks(chunks, risingFromChunk);
  shown.forEach((c, i) => {
    if (i > 0 && c.index !== shown[i - 1].index + 1) lines.push('      ...');
    let marker = '';
    if (c.index === risingFromChunk) marker = steady ? '  <- starts rising here' : '  <- largest rise';
    lines.push(`      ${label(c).padEnd(width)}  ${mb(c.retainedBytes)}${marker}`);
  });
  if (shown.length < chunks.length) {
    lines.push(`      (${shown.length} of ${chunks.length} chunks shown; every chunk is in memory.json)`);
  }
  return lines;
}
