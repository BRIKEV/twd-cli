import { describe, it, expect } from 'vitest';
import { formatRunComplete } from '../src/testSummary.js';
import { buildRunReport } from '../src/runReport.js';

const handlers = [
  { id: 's1', name: 'Login', type: 'suite' },
  { id: 't1', name: 'shows error on wrong password', parent: 's1', type: 'test' },
  { id: 't2', name: 'redirects on success', parent: 's1', type: 'test' },
  { id: 't3', name: 'validates email', parent: 's1', type: 'test' },
];

describe('formatRunComplete', () => {
  it('adds a line per viewport and names the viewport of each failure', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'boom', viewport: 'mobile' },
        { id: 't2', status: 'pass', viewport: 'desktop' },
      ],
      handlers,
      durationMs: 1000,
      viewports: [
        { name: 'desktop', width: 1280, height: 800, tests: 1 },
        { name: 'mobile', width: 767, height: 800, tests: 1 },
      ],
    });
    expect(block).toContain('  Viewports: desktop 1280x800 (1) | mobile 767x800 (1)');
    expect(block).toContain('    × Login > shows error on wrong password [mobile]');
  });

  it('formats an all-pass run as the three-line block', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'pass' },
        { id: 't2', status: 'pass' },
      ],
      handlers,
      durationMs: 4200,
    });
    expect(block).toBe(
      '--- Run complete ---\n' +
      '  Passed: 2 | Failed: 0 | Skipped: 0\n' +
      '  Duration: 4.2s'
    );
  });

  it('splits the duration into app ready and tests on a line of its own', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 41_700,
      appReadyMs: 20_300,
    });
    expect(block).toBe(
      '--- Run complete ---\n' +
      '  Passed: 1 | Failed: 0 | Skipped: 0\n' +
      '  Duration: 41.7s\n' +
      '  App ready: 20.3s | Tests: 21.4s'
    );
  });

  it('puts the warm-up between app ready and tests, and takes it out of the tests time', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 41_700,
      appReadyMs: 20_300,
      warmupMs: 5_000,
    });
    expect(block).toContain('  Duration: 41.7s\n  App ready: 20.3s | Warm-up: 5.0s | Tests: 16.4s');
  });

  it('shows the dev server start above the duration that does not include it', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 41_700,
      appReadyMs: 20_300,
      webServerMs: 8_200,
    });
    expect(block).toContain(
      '  Dev server start: 8.2s (not in Duration)\n  Duration: 41.7s\n  App ready: 20.3s | Tests: 21.4s'
    );
  });

  it('leaves the split out of a merged block', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 10_000,
      appReadyMs: 2_000,
      computeMs: 18_000,
      shards: [{ index: 1, executed: 1, failed: 0 }, { index: 2, executed: 0, failed: 0 }],
    });
    expect(block).not.toContain('App ready');
  });

  // A merged report keeps only the first shard's handlers, and twd-js ids are
  // random per page load, so a later shard's failure cannot be resolved from
  // them — it used to print as a raw id in the merged summary. Each entry now
  // carries the path its own shard resolved.
  it('prefers the path the shard resolved over its own handler lookup', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 'k3j2h1g9d', path: 'Cart > removes an item', status: 'fail', error: 'boom' },
        { id: 'z9y8x7w6v', path: 'Cart > applies a coupon', status: 'pass', retryAttempt: 2 },
      ],
      handlers,
      durationMs: 1000,
    });
    expect(block).toContain('× Cart > removes an item');
    expect(block).toContain('✓ Cart > applies a coupon (passed on attempt 2)');
    expect(block).not.toContain('k3j2h1g9d');
    expect(block).not.toContain('z9y8x7w6v');
  });

  // A live non-sharded run carries no path, and a null path is a legal value.
  it('falls back to the handler lookup, then the raw id', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'a' },
        { id: 't2', path: null, status: 'fail', error: 'b' },
        { id: 'ghost', status: 'fail', error: 'c' },
      ],
      handlers,
      durationMs: 1000,
    });
    expect(block).toContain('× Login > shows error on wrong password');
    expect(block).toContain('× Login > redirects on success');
    expect(block).toContain('× ghost');
  });

  it('counts skipped tests', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'pass' },
        { id: 't2', status: 'skip' },
      ],
      handlers,
      durationMs: 1000,
    });
    expect(block).toContain('  Passed: 1 | Failed: 0 | Skipped: 1');
  });

  it('appends the failure block with suite path and indented error', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'Expected element to be visible (at http://localhost:5173/login)' },
        { id: 't2', status: 'pass' },
        { id: 't3', status: 'fail', error: 'Timeout waiting for selector ".error"' },
      ],
      handlers,
      durationMs: 4200,
    });
    expect(block).toBe(
      '--- Run complete ---\n' +
      '  Passed: 1 | Failed: 2 | Skipped: 0\n' +
      '  Duration: 4.2s\n' +
      '\n' +
      '  Failed tests (2):\n' +
      '    × Login > shows error on wrong password\n' +
      '      Expected element to be visible (at http://localhost:5173/login)\n' +
      '    × Login > validates email\n' +
      '      Timeout waiting for selector ".error"'
    );
  });

  it('indents multi-line error messages to align under the test line', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'fail', error: 'line one\nline two' }],
      handlers,
      durationMs: 500,
    });
    expect(block).toContain('      line one\n      line two');
  });

  it('falls back to the test id when no handler matches', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 'ghost-id', status: 'fail', error: 'boom' }],
      handlers: [],
      durationMs: 500,
    });
    expect(block).toContain('    × ghost-id');
  });

  it('omits the failure block when everything passes', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 500,
    });
    expect(block).not.toContain('Failed tests');
  });

  it('appends the retried block for tests that passed on retry', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'pass', retryAttempt: 2 },
        { id: 't2', status: 'pass' },
      ],
      handlers,
      durationMs: 500,
    });
    expect(block).toContain(
      '\n' +
      '  Retried (1):\n' +
      '    ✓ Login > shows error on wrong password (passed on attempt 2)'
    );
  });

  it('omits the retried block when no test was retried', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 500,
    });
    expect(block).not.toContain('Retried');
  });

  it('contains no ANSI escape codes', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'boom' },
        { id: 't2', status: 'pass', retryAttempt: 2 },
        { id: 't3', status: 'skip' },
      ],
      handlers,
      durationMs: 500,
    });
    expect(/\x1b\[[0-9;]*m/.test(block)).toBe(false);
  });

  it('adds a "Not run" line when notRun > 0', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 1000,
      notRun: 3,
    });
    expect(block).toContain('  Not run: 3');
  });

  it('ends with the report path when given', () => {
    const out = formatRunComplete({ testStatus: [], handlers: [], durationMs: 0, reportPath: '.twd/report/index.html' });
    expect(out.split('\n').at(-1)).toBe('  Report: .twd/report/index.html');
  });

  it('puts the memory block before the report line', () => {
    const MB = 1024 * 1024;
    const memory = {
      verdict: 'stable', outcome: 'completed', baseline: 12 * MB, final: 13 * MB, retainedDelta: MB,
      highestSampled: null, chunks: [], risingFromChunk: null,
    };
    const lines = formatRunComplete({ testStatus: [], handlers: [], durationMs: 0, memory, reportPath: 'r/index.html' }).split('\n');
    expect(lines.slice(-6)).toEqual([
      '',
      '  Memory: ✓ stable',
      '    At start              12.0 MB',
      '    At end (after GC)     13.0 MB  +1.0 MB',
      '',
      '  Report: r/index.html',
    ]);
  });

  it('prints no memory block without --memory', () => {
    expect(formatRunComplete({ testStatus: [], handlers: [], durationMs: 0 })).not.toContain('Memory');
  });

  it('prints no report line without a path', () => {
    expect(formatRunComplete({ testStatus: [], handlers: [], durationMs: 0 })).not.toContain('Report:');
  });

  it('states the CPU throttle under the duration it explains', () => {
    // A throttled run is slower by design, and a red one was red under a
    // condition a normal run does not have. Neither may pass for an ordinary run.
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 42100,
      cpuThrottle: 6,
    });
    expect(block).toBe(
      '--- Run complete ---\n' +
      '  Passed: 1 | Failed: 0 | Skipped: 0\n' +
      '  Duration: 42.1s\n' +
      '  CPU throttle: 6x'
    );
  });

  it('prints no throttle line at full speed', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 1000,
      cpuThrottle: 1,
    });
    expect(block).not.toContain('CPU throttle');
  });

  it('omits the "Not run" line when notRun is 0', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass' }],
      handlers,
      durationMs: 1000,
    });
    expect(block).not.toContain('Not run');
  });

  it('appends an early-stop banner when stoppedEarly is true', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'boom' },
        { id: 't2', status: 'fail', error: 'boom' },
      ],
      handlers,
      durationMs: 1000,
      notRun: 5,
      stoppedEarly: true,
      maxFailures: 2,
    });
    expect(block).toContain('Stopped early');
    expect(block).toContain('maxFailures=2');
    expect(block).toContain('5 test(s) were not run');
    expect(block).toContain('"maxFailures": 0');
  });

  it('does not claim "0 test(s) were not run" when nothing was skipped', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'fail', error: 'boom' },
        { id: 't2', status: 'fail', error: 'boom' },
      ],
      handlers,
      durationMs: 1000,
      notRun: 0,
      stoppedEarly: true,
      maxFailures: 2,
    });
    expect(block).toContain('Stopped early');
    expect(block).not.toContain('0 test(s) were not run');
  });
});

describe('formatRunComplete with --repeat', () => {
  const checkout = [
    { id: 's', name: 'Checkout', type: 'suite' },
    { id: 't1', name: 'pays', parent: 's', type: 'test' },
    { id: 't2', name: 'checkout flow', parent: 's', type: 'test' },
  ];

  it('counts tests and lists a test that both passed and failed as flaky', () => {
    const block = formatRunComplete({
      testStatus: [
        { id: 't1', status: 'pass', runs: 10, passes: 10, skips: 0 },
        {
          id: 't2',
          status: 'fail',
          runs: 10,
          passes: 8,
          skips: 0,
          error: 'Expected element [data-testid="total"] to have text "42.00"',
        },
      ],
      handlers: checkout,
      durationMs: 41300,
      repeat: 10,
    });
    expect(block).toBe(
      '--- Run complete ---\n' +
      '  Passed: 1 | Failed: 1 | Skipped: 0\n' +
      '  Duration: 41.3s\n' +
      '  Repeat: 10x\n' +
      '\n' +
      '  Flaky (1):\n' +
      '    ~ Checkout > checkout flow (8/10 passed)\n' +
      '      Expected element [data-testid="total"] to have text "42.00"'
    );
  });

  it('lists a test that failed every round with its pass count, not as flaky', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'fail', error: 'boom', runs: 10, passes: 0, skips: 0 }],
      handlers,
      durationMs: 1000,
      repeat: 10,
    });
    expect(block).toContain('  Passed: 0 | Failed: 1 | Skipped: 0');
    expect(block).toContain('  Repeat: 10x');
    expect(block).toContain('    × Login > shows error on wrong password (0/10 passed)');
    expect(block).toContain('      boom');
    expect(block).not.toContain('Flaky');
  });

  it('counts a partly skipped test once, as passed, not by rounds', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass', runs: 3, passes: 2, skips: 1 }],
      handlers,
      durationMs: 1000,
      repeat: 3,
    });
    expect(block).toContain('  Passed: 1 | Failed: 0 | Skipped: 0');
    expect(block).not.toContain('Flaky');
    expect(block).not.toContain('Failed tests');
  });

  it('reports the same counts as buildRunReport for 3 tests x 10 rounds, one failing 2 rounds', () => {
    const testStatus = [
      { id: 't1', status: 'pass', runs: 10, passes: 10, skips: 0 },
      { id: 't2', status: 'fail', runs: 10, passes: 8, skips: 0, error: 'boom' },
      { id: 't3', status: 'pass', runs: 10, passes: 10, skips: 0 },
    ];
    const block = formatRunComplete({ testStatus, handlers, durationMs: 1000, repeat: 10 });
    const report = buildRunReport({
      shard: { index: 1, total: 1 },
      startedAt: 1000,
      endedAt: 2000,
      allTestIds: ['t1', 't2', 't3'],
      handlers,
      tests: testStatus,
      executed: 3,
      notRun: 0,
      stoppedEarly: false,
      repeat: 10,
    });
    expect(report.summary).toMatchObject({ passed: 2, failed: 1, skipped: 0 });
    expect(block).toContain('  Passed: 2 | Failed: 1 | Skipped: 0');
  });

  it('leaves a single run unchanged when repeat is absent', () => {
    const block = formatRunComplete({
      testStatus: [{ id: 't1', status: 'fail', error: 'boom' }],
      handlers,
      durationMs: 1000,
    });
    expect(block).not.toContain('Repeat:');
    expect(block).not.toContain('Flaky');
    expect(block).toContain('  Passed: 0 | Failed: 1 | Skipped: 0');
    expect(block).toContain('    × Login > shows error on wrong password');
    expect(block).not.toContain('(0/1 passed)');
  });
});

describe('formatRunComplete with shards', () => {
  const handlers = [
    { id: 's1', name: 'Login', parent: null, type: 'suite' },
    { id: 't1', name: 'works', parent: 's1', type: 'test' },
  ];
  const testStatus = [{ id: 't1', status: 'pass' }];

  function shard(index, overrides = {}) {
    return { index, total: 4, executed: 30, failed: 0, notRun: 0, stoppedEarly: false, ...overrides };
  }

  it('adds a shard breakdown line when more than one shard merged', () => {
    const output = formatRunComplete({
      testStatus, handlers, durationMs: 38_200, computeMs: 134_200,
      shards: [shard(1), shard(2, { failed: 3 }), shard(3), shard(4)],
    });
    expect(output).toContain('Shards: 1 ✓30 | 2 ✗30 | 3 ✓30 | 4 ✓30');
  });

  it('reports wall clock and compute separately for a merged run', () => {
    const output = formatRunComplete({
      testStatus, handlers, durationMs: 38_200, computeMs: 134_200,
      shards: [shard(1), shard(2)],
    });
    expect(output).toContain('Duration: 38.2s wall | 134.2s across 2 shards');
  });

  // The existing single-run format must not shift.
  it('keeps the plain duration line when there are no shards', () => {
    const output = formatRunComplete({ testStatus, handlers, durationMs: 4_200 });
    expect(output).toContain('Duration: 4.2s');
    expect(output).not.toContain('wall');
    expect(output).not.toContain('Shards:');
  });

  it('keeps the plain duration line for a single shard', () => {
    const output = formatRunComplete({
      testStatus, handlers, durationMs: 4_200, computeMs: 4_200, shards: [shard(1, { total: 1 })],
    });
    expect(output).toContain('Duration: 4.2s');
    expect(output).not.toContain('Shards:');
  });
});

// The diagnostics snapshot travels out of the page as raw data on the failure
// entry (src/index.js), and is rendered here rather than in twd-js. See
// src/failureDiagnostics.js for why the split sits where it does.
describe('formatRunComplete diagnostics block', () => {
  const failing = (diagnostics) => ({
    id: 't1',
    status: 'fail',
    diagnostics,
    error: 'AssertionError: expected 0 rows (at http://localhost:5173/cg-1/settings/catalog)',
  });

  it('prints the mock-rule row above the error message', () => {
    const output = formatRunComplete({
      testStatus: [failing({
        location: '/cg-1/settings/catalog',
        mockRules: { registered: 7, triggered: 6, untriggered: ['catalog'] },
      })],
      handlers,
      durationMs: 1000,
    });
    expect(output).toContain(
      '    × Login > shows error on wrong password\n' +
      '      mock rules  6/7 triggered — catalog never requested\n' +
      '      AssertionError: expected 0 rows (at http://localhost:5173/cg-1/settings/catalog)'
    );
  });

  it('indents every row of a multi-alias block to the error column', () => {
    const output = formatRunComplete({
      testStatus: [failing({
        location: '/cg-1',
        mockRules: { registered: 4, triggered: 1, untriggered: ['catalog', 'profile'] },
      })],
      handlers,
      durationMs: 1000,
    });
    expect(output).toContain(
      '      mock rules  1/4 triggered — 2 never requested\n' +
      '                  ✗ catalog\n' +
      '                  ✗ profile\n'
    );
  });

  // twd-js 1.9.0 and earlier send no snapshot at all. The failure must print
  // exactly as it always has.
  it('is byte-identical to the old output when no snapshot is present', () => {
    const args = { handlers, durationMs: 1000 };
    const withField = formatRunComplete({ testStatus: [failing(undefined)], ...args });
    const withoutField = formatRunComplete({
      testStatus: [{ id: 't1', status: 'fail', error: failing().error }],
      ...args,
    });
    expect(withField).toBe(withoutField);
    expect(withField).not.toContain('mock rules');
  });

  // A test that failed an attempt then passed carries no snapshot on the pass
  // entry, so a retried-then-green run stays clean.
  it('prints no block for a test that passed on retry', () => {
    const output = formatRunComplete({
      testStatus: [{ id: 't1', status: 'pass', retryAttempt: 2 }],
      handlers,
      durationMs: 1000,
    });
    expect(output).not.toContain('mock rules');
    expect(output).toContain('Retried (1):');
  });
});
