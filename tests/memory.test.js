import { describe, it, expect, vi } from 'vitest';
import {
  withPreciseMemoryArg, settledHeap, createMemoryTracker, judgeMemory,
  buildMemoryReport, formatMemoryBlock, GROWTH_RULE,
} from '../src/memory.js';

const MB = 1024 * 1024;
const chunks = (...values) => values.map((v, i) => ({
  index: i + 1, from: i * 10 + 1, to: (i + 1) * 10, tests: [], retainedBytes: v * MB,
}));

describe('withPreciseMemoryArg', () => {
  it('adds the flag once without mutating the config array', () => {
    const args = ['--no-sandbox'];
    expect(withPreciseMemoryArg(args)).toEqual(['--no-sandbox', '--enable-precise-memory-info']);
    expect(args).toEqual(['--no-sandbox']);
    expect(withPreciseMemoryArg(['--enable-precise-memory-info'])).toEqual(['--enable-precise-memory-info']);
    expect(withPreciseMemoryArg(undefined)).toEqual(['--enable-precise-memory-info']);
  });
});

describe('settledHeap', () => {
  it('forces a GC before reading the heap', async () => {
    const order = [];
    const cdp = { send: vi.fn(async (m) => { order.push(m); }) };
    const page = { evaluate: vi.fn(async () => { order.push('read'); return { bytes: 1, at: 2 }; }) };
    expect(await settledHeap(page, cdp)).toEqual({ bytes: 1, at: 2 });
    expect(order).toEqual(['HeapProfiler.collectGarbage', 'read']);
  });
});

describe('createMemoryTracker', () => {
  it('numbers chunks by position and keeps the highest sample with its test', () => {
    const tracker = createMemoryTracker();
    tracker.setBaseline({ bytes: 10, at: 100 });
    tracker.addChunk({
      tests: ['a', 'b'],
      heapSamples: [
        { test: 'a', start: { bytes: 11, at: 110 }, end: { bytes: 30, at: 150 } },
        { test: 'b', start: { bytes: 12, at: 160 }, end: null },
      ],
      settled: { bytes: 12, at: 170 },
    });
    tracker.addChunk({ tests: ['c'], heapSamples: [], settled: { bytes: 13, at: 200 } });
    const snap = tracker.snapshot();
    expect(snap.baseline).toBe(10);
    expect(snap.chunks.map(({ from, to, retainedBytes }) => [from, to, retainedBytes])).toEqual([[1, 2, 12], [3, 3, 13]]);
    expect(snap.peak).toEqual({ bytes: 30, test: 'a', atMs: 50 });
    expect(snap.perTest).toEqual([
      { test: 'a', startBytes: 11, endBytes: 30 },
      { test: 'b', startBytes: 12, endBytes: null },
    ]);
  });

  it('is unavailable when the browser has no performance.memory', () => {
    const tracker = createMemoryTracker();
    tracker.setBaseline(null);
    expect(tracker.available).toBe(false);
  });
});

describe('judgeMemory', () => {
  it('is unavailable without a baseline', () => {
    expect(judgeMemory({ baseline: null, chunks: [] }).verdict).toBe('unavailable');
  });

  it(`needs ${GROWTH_RULE.minChunks} chunks before judging`, () => {
    expect(judgeMemory({ baseline: 1, chunks: chunks(10, 50) }).verdict).toBe('insufficient-data');
  });

  it('ignores the jump from the baseline to the first chunk', () => {
    expect(judgeMemory({ baseline: 1 * MB, chunks: chunks(40, 41, 41) }).verdict).toBe('stable');
  });

  it('is stable when growth stays under the threshold', () => {
    expect(judgeMemory({ baseline: 12 * MB, chunks: chunks(13, 15, 17) }).verdict).toBe('stable');
  });

  it('is stable when the heap goes back down in most steps', () => {
    expect(judgeMemory({ baseline: 12 * MB, chunks: chunks(13, 30, 20, 25, 22, 31) }).verdict).toBe('stable');
  });

  it('scales the threshold with a large heap', () => {
    expect(judgeMemory({ baseline: 90 * MB, chunks: chunks(100, 110, 120) }).verdict).toBe('stable');
    expect(judgeMemory({ baseline: 90 * MB, chunks: chunks(100, 115, 130) }).verdict).toBe('growing');
  });

  it('marks where the final run of increases starts', () => {
    expect(judgeMemory({ baseline: 12 * MB, chunks: chunks(13, 22, 35) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 1 });
    expect(judgeMemory({ baseline: 12 * MB, chunks: chunks(13, 20, 19, 30, 40) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 3 });
  });
});

describe('buildMemoryReport', () => {
  it('takes the last chunk as the final value and the delta against the baseline', () => {
    const report = buildMemoryReport({ baseline: 12 * MB, chunks: chunks(13, 14, 13), perTest: [], peak: null });
    expect(report).toMatchObject({
      schemaVersion: 1,
      outcome: 'completed',
      source: 'performance.memory.usedJSHeapSize',
      unit: 'bytes',
      verdict: 'stable',
      final: 13 * MB,
      retainedDelta: 1 * MB,
    });
  });

  it('falls back to the baseline when no chunk finished', () => {
    const report = buildMemoryReport({ baseline: 12, chunks: [], perTest: [], peak: null }, { outcome: 'interrupted' });
    expect(report.final).toBe(12);
    expect(report.retainedDelta).toBe(0);
    expect(report.outcome).toBe('interrupted');
  });
});

describe('formatMemoryBlock', () => {
  it('prints nothing without a report', () => {
    expect(formatMemoryBlock(null)).toEqual([]);
  });

  it('prints the stable block without the chunk list', () => {
    const report = buildMemoryReport({
      baseline: 12 * MB, chunks: chunks(13, 13, 13), perTest: [],
      peak: { bytes: 21 * MB, test: 'dashboard > load charts', atMs: 10 },
    });
    expect(formatMemoryBlock(report)).toEqual([
      '  Memory: ✓ stable',
      '    At start              12.0 MB',
      '    Highest sampled       21.0 MB  (during "dashboard > load charts")',
      '    At end (after GC)     13.0 MB  +1.0 MB',
    ]);
  });

  it('lists every chunk and the marker when memory grows', () => {
    const report = buildMemoryReport({ baseline: 12 * MB, chunks: chunks(13, 22, 35), perTest: [], peak: null });
    const lines = formatMemoryBlock(report);
    expect(lines[0]).toBe('  Memory: ⚠ retained memory growing');
    expect(lines.slice(-3)).toEqual([
      '      tests 1-10   13.0 MB  <- starts rising here',
      '      tests 11-20  22.0 MB',
      '      tests 21-30  35.0 MB',
    ]);
  });

  it('says when the data is partial or unavailable', () => {
    const partial = buildMemoryReport({ baseline: 12, chunks: [], perTest: [], peak: null }, { outcome: 'interrupted' });
    expect(formatMemoryBlock(partial).at(-1)).toBe('    (partial: the run was interrupted)');
    const none = buildMemoryReport({ baseline: null, chunks: [], perTest: [], peak: null });
    expect(formatMemoryBlock(none)).toEqual(['  Memory: not available (this browser has no performance.memory)']);
  });
});
