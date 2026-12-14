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

  // Shaped after a 209-test back office run, 21 chunks of 10.
  it('stays stable when retained memory creeps up and flattens', () => {
    const clean = [44.3, 46.0, 47.4, 48.5, 49.3, 49.9, 50.3, 50.6, 50.8, 50.9, 51.0,
      51.0, 51.1, 51.1, 51.2, 51.2, 51.2, 51.3, 51.3, 51.3, 51.3];
    expect(judgeMemory({ baseline: 40 * MB, chunks: chunks(...clean) }).verdict).toBe('stable');
  });

  it('marks the first chunk for a steady leak, whatever chunk rose most by noise', () => {
    const steady = Array.from({ length: 21 }, (_, i) => 45 + i * 1.5 + (i === 13 ? 0.4 : 0));
    expect(judgeMemory({ baseline: 40 * MB, chunks: chunks(...steady) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 1, growthPattern: 'steady' });
  });

  it('keeps a noisy steady leak steady when its largest rise is twice the median', () => {
    const rises = [0.6, 0.9, 1.1, 1.2, 1.3, 1.4, 1.4, 1.5, 1.5, 1.5, 1.5, 1.6, 1.6, 1.7, 1.8, 1.9, 2.0, 2.2, 2.4, 2.9];
    const noisy = rises.reduce((acc, r) => [...acc, acc.at(-1) + r], [45]);
    expect(judgeMemory({ baseline: 40 * MB, chunks: chunks(...noisy) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 1, growthPattern: 'steady' });
  });

  it('still calls a leak whose tests span several chunks a jump', () => {
    const spread = [44, 44.2, 44.4, 44.6, 44.8, 48.8, 52.9, 56.8, 57, 57.2, 57.4, 57.6, 57.8];
    expect(judgeMemory({ baseline: 40 * MB, chunks: chunks(...spread) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 7, growthPattern: 'jump' });
  });

  it('marks the chunk with the jump, not a later rising streak', () => {
    const jump = [44.3, 46.0, 47.4, 49.0, 50.5, 52.0, 54.2, 68.4, 72.1, 75.8, 79.0,
      82.6, 85.9, 85.7, 88.8, 87.9, 88.0, 88.1, 88.2, 88.3, 88.4];
    expect(judgeMemory({ baseline: 40 * MB, chunks: chunks(...jump) }))
      .toEqual({ verdict: 'growing', risingFromChunk: 8, growthPattern: 'jump' });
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

  it('lists every chunk of a short steady rise with the marker on the first', () => {
    const report = buildMemoryReport({ baseline: 12 * MB, chunks: chunks(13, 22, 35), perTest: [], peak: null });
    const lines = formatMemoryBlock(report);
    expect(lines[0]).toBe('  Memory: ⚠ retained memory growing');
    expect(lines.slice(-4)).toEqual([
      '    Retained after each chunk of tests (after GC), rising steadily from the start:',
      '      tests 1-10   13.0 MB  <- starts rising here',
      '      tests 11-20  22.0 MB',
      '      tests 21-30  35.0 MB',
    ]);
  });

  it('condenses a long list to the first, the jump and the last chunk', () => {
    const values = [44, 45, 46, 47, 48, 49, 50, 70, 71, 72, 73];
    const report = buildMemoryReport({ baseline: 40 * MB, chunks: chunks(...values), perTest: [], peak: null });
    const lines = formatMemoryBlock(report);
    expect(lines.slice(-8)).toEqual([
      '    Retained after each chunk of tests (after GC), the largest rise is marked:',
      '      tests 1-10     44.0 MB',
      '      ...',
      '      tests 61-70    50.0 MB',
      '      tests 71-80    70.0 MB  <- largest rise',
      '      ...',
      '      tests 101-110  73.0 MB',
      '      (4 of 11 chunks shown; every chunk is in memory.json)',
    ]);
    expect(report.chunks).toHaveLength(11);
  });

  it('says when the data is partial or unavailable', () => {
    const partial = buildMemoryReport({ baseline: 12, chunks: [], perTest: [], peak: null }, { outcome: 'interrupted' });
    expect(formatMemoryBlock(partial).at(-1)).toBe('    (partial: the run was interrupted)');
    const none = buildMemoryReport({ baseline: null, chunks: [], perTest: [], peak: null });
    expect(formatMemoryBlock(none)).toEqual(['  Memory: not available (this browser has no performance.memory)']);
  });
});
