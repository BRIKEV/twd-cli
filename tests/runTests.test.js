import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from 'node:events';
import path from 'path';
import { runTests } from "../src/index.js";
import { REPORT_SCHEMA_VERSION } from "../src/runReport.js";

vi.mock('fs');
vi.mock('puppeteer');
// resolveReportOptions stays real: it is pure config-shaping logic the report
// tests exercise directly, and only loadConfig needs a per-test stub.
vi.mock('../src/config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadConfig: vi.fn(),
  };
});
vi.mock('../src/contracts.js', () => ({
  loadContracts: vi.fn(),
  validateMocks: vi.fn(),
}));
vi.mock('../src/contractReport.js', () => ({
  printContractReport: vi.fn(),
}));
vi.mock('../src/changedTests.js', () => ({
  resolveChangedTitles: vi.fn(),
}));
// parseWebServer stays real; starting a process is covered in webServer.test.js.
vi.mock('../src/webServer.js', async (importOriginal) => ({
  ...(await importOriginal()),
  startWebServer: vi.fn(),
}));
vi.mock('../src/snapshotReport.js', () => ({
  clearFailureCaptures: vi.fn(),
  listFailureCaptures: vi.fn(() => []),
}));
// The two ffmpeg-spawning helpers are mocked so no test needs a real binary.
// The two hold helpers are mocked so their call ordering is observable here;
// their real behavior is covered in tests/recorder.test.js. watchRecorder and
// stopRecording are deliberately NOT mocked: the hang they exist to prevent
// only shows up in the wiring, so these tests run the real ones.
vi.mock('../src/recorder.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    assertFfmpegCapable: vi.fn(),
    transcodeForPlayback: vi.fn(() => ({ ok: true })),
    holdOpeningFrame: vi.fn(),
    holdFinalFrame: vi.fn(),
  };
});

import fs from 'fs';
import puppeteer from 'puppeteer';
import { loadConfig } from '../src/config.js';
import { loadContracts, validateMocks } from '../src/contracts.js';
import { printContractReport } from '../src/contractReport.js';
import { resolveChangedTitles } from '../src/changedTests.js';
import { startWebServer } from '../src/webServer.js';
import { clearFailureCaptures, listFailureCaptures } from '../src/snapshotReport.js';
import { assertFfmpegCapable, transcodeForPlayback, holdOpeningFrame, holdFinalFrame } from '../src/recorder.js';

// puppeteer's screencast returns a PassThrough fed by ffmpeg's stdout, and the
// stream ending early is the only signal that the encoder died. A plain object
// would make watchRecorder untestable here.
function createMockRecorder(stop) {
  const recorder = new EventEmitter();
  recorder.stop = stop ?? vi.fn().mockResolvedValue(undefined);
  return recorder;
}

function createMockPage({ handlers = [], testStatus = [], recorder } = {}) {
  return {
    goto: vi.fn(),
    waitForSelector: vi.fn(),
    evaluate: vi.fn()
      .mockResolvedValueOnce(handlers) // enumeration pass returns handler metadata
      .mockResolvedValue(testStatus),  // each chunk run returns its testStatus array
    exposeFunction: vi.fn(),
    evaluateOnNewDocument: vi.fn(),
    setViewport: vi.fn(),
    emulateCPUThrottling: vi.fn(),
    addStyleTag: vi.fn(),
    screencast: vi.fn().mockResolvedValue(recorder ?? createMockRecorder()),
  };
}

// Runs a function destined for evaluateOnNewDocument against a stand-in window,
// and hands back what it wrote.
function runInjected(inject, flags) {
  const had = 'window' in globalThis;
  const previous = globalThis.window;
  const win = {};
  globalThis.window = win;
  try {
    inject(flags);
  } finally {
    if (had) globalThis.window = previous;
    else delete globalThis.window;
  }
  return win;
}

function createMockBrowser(page) {
  return {
    newPage: vi.fn().mockResolvedValue(page),
    close: vi.fn(),
  };
}

const defaultMockConfig = {
  url: 'http://localhost:5173',
  timeout: 10000,
  coverage: false,
  coverageDir: './coverage',
  nycOutputDir: './.nyc_output',
  headless: true,
  puppeteerArgs: [],
  retryCount: 2,
  maxFailures: 10,
  chunkSize: 50,
  viewport: { width: 1280, height: 800 },
  snapshotDir: '__twd_snapshots__',
};

describe("runTests", () => {
  let consoleSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should pass retryCount to page.evaluate", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      retryCount: 3,
    });

    await runTests();

    // page.evaluate is called with (fn, retryCount, selectedIds)
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 3, ['1']);
  });

  it("should pass protocolTimeout to puppeteer.launch", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      protocolTimeout: 600000,
    });

    await runTests();

    expect(puppeteer.launch).toHaveBeenCalledWith(
      expect.objectContaining({ protocolTimeout: 600000 })
    );
  });

  it("should pass navigationTimeout to page.goto", async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      navigationTimeout: 90000,
    });

    await runTests();

    expect(page.goto).toHaveBeenCalledWith('http://localhost:5173', { timeout: 90000 });
  });

  it("reports the time until the app was ready apart from the tests", async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const page = createMockPage({
      handlers: [{ id: 't', name: 'loads', type: 'test' }],
      testStatus: [{ id: 't', status: 'pass' }],
    });
    page.goto = vi.fn(async () => { now += 20_000; });
    page.waitForSelector = vi.fn(async () => { now += 300; });
    const runChunk = page.evaluate;
    page.evaluate = vi.fn(async (...args) => {
      if (args.length > 1) now += 21_400;
      return runChunk(...args);
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();
    clock.mockRestore();

    const block = consoleSpy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('--- Run complete ---'));
    expect(block).toContain('  Duration: 41.7s\n  App ready: 20.3s | Tests: 21.4s');
  });

  it("should print a navigationTimeout hint when the first load times out", async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    const navError = new Error('Navigation timeout of 30000 ms exceeded');
    navError.name = 'TimeoutError';
    page.goto = vi.fn().mockRejectedValue(navError);
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      navigationTimeout: 30000,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('Navigation timeout');

    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('"navigationTimeout"'))).toBe(true);
    errorSpy.mockRestore();
  });

  it("should print a protocolTimeout hint when the run aborts on timeout", async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = createMockPage({});
    const timeoutError = new Error('Runtime.callFunctionOn timed out.');
    timeoutError.name = 'ProtocolError';
    page.evaluate = vi.fn().mockRejectedValue(timeoutError);
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await expect(runTests()).rejects.toThrow('timed out');

    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('protocolTimeout'))).toBe(true);
    expect(browser.close).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("should include retried tests in the run-complete block", async () => {
    const testStatus = [
      { id: '1', status: 'pass', retryAttempt: 2 },
      { id: '2', status: 'pass' },
    ];
    const handlers = [
      { id: '1', name: 'flaky test', type: 'test' },
      { id: '2', name: 'stable test', type: 'test' },
    ];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    const logs = consoleSpy.mock.calls.map(c => String(c[0]));
    const block = logs.find(l => l.startsWith('--- Run complete ---'));
    expect(block).toBeDefined();
    expect(block).toContain('Retried (1):');
    expect(block).toContain('✓ flaky test (passed on attempt 2)');
  });

  it("should not include a retried section when no tests were retried", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    const logs = consoleSpy.mock.calls.map(c => String(c[0]));
    const block = logs.find(l => l.startsWith('--- Run complete ---'));
    expect(block).toBeDefined();
    expect(block).not.toContain('Retried');
  });

  it("should return true when tests have failures", async () => {
    const testStatus = [{ id: '1', status: 'fail', error: 'boom' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    const result = await runTests();

    expect(result).toBe(true);
  });

  it("should return false when all tests pass", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    const result = await runTests();

    expect(result).toBe(false);
  });

  it("accumulates results across multiple chunks", async () => {
    const handlers = [
      { id: 's1', name: 'Suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 's1', type: 'test' },
      { id: 't2', name: 't2', parent: 's1', type: 'test' },
      { id: 't3', name: 't3', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)                                   // enumeration
        .mockResolvedValueOnce([{ id: 't1', status: 'pass' }])             // chunk 1
        .mockResolvedValueOnce([{ id: 't2', status: 'fail', error: 'boom' }]) // chunk 2
        .mockResolvedValueOnce([{ id: 't3', status: 'pass' }]),            // chunk 3
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, chunkSize: 1 });

    const result = await runTests();

    expect(result).toBe(true); // one failure across chunks
    expect(page.evaluate).toHaveBeenCalledTimes(4); // enumeration + 3 chunks
    const block = consoleSpy.mock.calls.map((c) => String(c[0])).at(-1);
    expect(block).toContain('Passed: 2 | Failed: 1 | Skipped: 0');
  });

  it("should skip contract validation when no contracts configured", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    expect(loadContracts).not.toHaveBeenCalled();
  });

  it("should run contract validation when contracts configured", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      contracts: [{ source: './openapi.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests();

    expect(loadContracts).toHaveBeenCalled();
    expect(page.exposeFunction).toHaveBeenCalledWith('__twdCollectMock', expect.any(Function));
  });

  it("should return true when contract errors in error mode", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      contracts: [{ source: './openapi.json', mode: 'error' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(true);

    const result = await runTests();

    expect(result).toBe(true);
  });

  it("preserves responseHeaders through the __twdCollectMock spread", async () => {
    const testStatus = [{ id: 't-1', status: 'pass' }];
    const handlers = [{ id: 't-1', name: 'test1', type: 'test' }];

    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers) // enumeration pass
        // Drive the registered __twdCollectMock callback from inside page.evaluate,
        // mirroring how a real browser test would trigger it.
        .mockImplementation(async () => {
          const exposed = page.exposeFunction.mock.calls.find(
            (c) => c[0] === '__twdCollectMock'
          );
          expect(exposed).toBeDefined();
          const collectMock = exposed[1];
          await collectMock({
            alias: 'getPhoto',
            url: '/v1/photo',
            method: 'GET',
            status: 200,
            response: 'bin',
            testId: 't-1',
            responseHeaders: { 'Content-Type': 'image/png' },
          });
          return testStatus;
        }),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      contracts: [{ source: './openapi.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([{ /* sentinel contract */ }]);

    let capturedMocks;
    vi.mocked(validateMocks).mockImplementation((mocks) => {
      capturedMocks = mocks;
      return { results: [], skipped: [] };
    });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests();

    expect(capturedMocks).toBeDefined();
    const entries = Array.from(capturedMocks.values());
    expect(entries).toHaveLength(1);
    expect(entries[0].responseHeaders).toEqual({ 'Content-Type': 'image/png' });
    expect(entries[0].alias).toBe('getPhoto');
    expect(entries[0].occurrence).toBe(1);
  });

  it("passes all test ids to the run evaluate when no filter", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['1']);
  });

  it("runs only matching tests when a --test filter is given", async () => {
    const registry = [
      { id: 's1', name: 'Login', parent: undefined, type: 'suite' },
      { id: 't1', name: 'shows error', parent: 's1', type: 'test' },
      { id: 't2', name: 'redirects', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(registry)                    // enumeration pass
        .mockResolvedValueOnce([{ id: 't1', status: 'pass' }]), // chunk run pass
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    const result = await runTests({ testFilters: ['shows error'] });

    expect(result).toBe(false);
    // second evaluate call is the run; selectedIds is the matched ids
    expect(page.evaluate).toHaveBeenNthCalledWith(2, expect.any(Function), 2, ['t1']);
  });

  it("returns true and skips the run when a filter matches nothing", async () => {
    const registry = [
      { id: 't1', name: 'shows error', parent: undefined, type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn().mockResolvedValueOnce(registry),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await runTests({ testFilters: ['nope'] });

    expect(result).toBe(true);
    expect(page.evaluate).toHaveBeenCalledTimes(1); // enumeration only, no run
    expect(browser.close).toHaveBeenCalled();
    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('No tests matched') && e.includes('nope'))).toBe(true);
    errorSpy.mockRestore();
  });

  it("warns about filters that matched nothing on a partial match", async () => {
    const registry = [
      { id: 's1', name: 'Login', parent: undefined, type: 'suite' },
      { id: 't1', name: 'shows error', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(registry)
        .mockResolvedValueOnce([{ id: 't1', status: 'pass' }]),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await runTests({ testFilters: ['Login', 'nope'] });

    expect(result).toBe(false);
    expect(page.evaluate).toHaveBeenNthCalledWith(2, expect.any(Function), 2, ['t1']);
    const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes('matched no tests') && w.includes('nope'))).toBe(true);
    expect(warnings.some((w) => w.includes('"Login"'))).toBe(false);
    warnSpy.mockRestore();
  });

  it("skips coverage collection when a filter is active", async () => {
    const registry = [
      { id: 't1', name: 'shows error', parent: undefined, type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(registry)
        .mockResolvedValueOnce([{ id: 't1', status: 'pass' }]),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, coverage: true });

    await runTests({ testFilters: ['shows error'] });

    // only the 2 evaluate calls happened (enumeration + run); coverage would be a 3rd
    expect(page.evaluate).toHaveBeenCalledTimes(2);
    // The report folder itself still gets written; only coverage is skipped.
    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.includes('.nyc_output') || f.endsWith('coverage.json'))).toBe(false);
  });

  it("prints the run-complete block last, with failure paths and errors", async () => {
    const testStatus = [
      { id: '1', status: 'pass' },
      { id: '2', status: 'fail', error: 'boom (at http://localhost:5173/form)' },
      { id: '3', status: 'skip' },
    ];
    const handlers = [
      { id: 's1', name: 'Form', type: 'suite' },
      { id: '1', name: 'should render', parent: 's1', type: 'test' },
      { id: '2', name: 'should submit form', parent: 's1', type: 'test' },
      { id: '3', name: 'should show error', parent: 's1', type: 'test' },
    ];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    const block = logs[logs.length - 1];
    expect(block.startsWith('--- Run complete ---')).toBe(true);
    expect(block).toContain('Passed: 1 | Failed: 1 | Skipped: 1');
    expect(block).toContain('× Form > should submit form');
    expect(block).toContain('boom (at http://localhost:5173/form)');
  });

  it("prints no config dump and no per-test tree chatter", async () => {
    const testStatus = [{ id: '1', status: 'pass' }];
    const handlers = [{ id: '1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus });
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Configuration:'))).toBe(false);
    expect(logs.some((l) => l.startsWith('Starting TWD test runner'))).toBe(false);
    expect(logs.some((l) => l.startsWith('Tests to report'))).toBe(false);
    expect(logs.some((l) => l.startsWith('Browser closed'))).toBe(false);
    expect(logs.some((l) => l === 'Running 1 test(s)...')).toBe(true);
  });

  it("marks rethrown errors as reported", async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    const bootError = new Error('net::ERR_CONNECTION_REFUSED at http://localhost:5173');
    page.goto = vi.fn().mockRejectedValue(bootError);
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('ERR_CONNECTION_REFUSED');

    expect(bootError.reported).toBe(true);
    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('Is your dev server running?'))).toBe(true);
    errorSpy.mockRestore();
  });

  it("falls back to printing the stack for unrecognized errors", async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    const unknownError = new Error('weird boom');
    page.goto = vi.fn().mockRejectedValue(unknownError);
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('weird boom');

    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('Error running tests: weird boom'))).toBe(true);
    expect(errors.some((e) => e.includes('at '))).toBe(true);
    expect(errors.some((e) => e.includes('Is your dev server running?'))).toBe(false);
    errorSpy.mockRestore();
  });

  it("stops early once maxFailures is reached and reports Not run", async () => {
    const handlers = [
      { id: 's1', name: 'Suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 's1', type: 'test' },
      { id: 't2', name: 't2', parent: 's1', type: 'test' },
      { id: 't3', name: 't3', parent: 's1', type: 'test' },
      { id: 't4', name: 't4', parent: 's1', type: 'test' },
      { id: 't5', name: 't5', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)                             // enumeration
        .mockResolvedValueOnce([{ id: 't1', status: 'fail', error: 'a' }]) // chunk 1
        .mockResolvedValueOnce([{ id: 't2', status: 'fail', error: 'b' }]), // chunk 2
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      maxFailures: 2,
      chunkSize: 1,
    });

    const result = await runTests();

    expect(result).toBe(true);
    // enumeration + exactly 2 chunks (stopped; did NOT run t3..t5)
    expect(page.evaluate).toHaveBeenCalledTimes(3);
    const block = consoleSpy.mock.calls.map((c) => String(c[0])).at(-1);
    expect(block).toContain('Not run: 3');
    expect(block).toContain('Stopped early');
    expect(block).toContain('maxFailures=2');
  });

  it("runs every chunk when maxFailures is 0 (bail disabled)", async () => {
    const handlers = [
      { id: 's1', name: 'Suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 's1', type: 'test' },
      { id: 't2', name: 't2', parent: 's1', type: 'test' },
      { id: 't3', name: 't3', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)
        .mockResolvedValue([{ id: 'x', status: 'fail', error: 'boom' }]),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      maxFailures: 0,
      chunkSize: 1,
    });

    await runTests();

    // enumeration + 3 chunks; never bailed
    expect(page.evaluate).toHaveBeenCalledTimes(4);
  });

  it("skips contract validation when the run stops early", async () => {
    const handlers = [
      { id: 's1', name: 'Suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 's1', type: 'test' },
      { id: 't2', name: 't2', parent: 's1', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)
        .mockResolvedValueOnce([{ id: 't1', status: 'fail', error: 'a' }])
        .mockResolvedValueOnce([{ id: 't2', status: 'fail', error: 'b' }]),
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      maxFailures: 2,
      chunkSize: 1,
      contracts: [{ source: './openapi.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);

    const result = await runTests();

    expect(result).toBe(true);
    expect(validateMocks).not.toHaveBeenCalled();
  });

  it("dedupes repeated suite-level skip entries across chunks", async () => {
    const handlers = [
      { id: 'sk', name: 'Skipped suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 'sk', type: 'test' },
      { id: 't2', name: 't2', parent: 'sk', type: 'test' },
      { id: 't3', name: 't3', parent: 'sk', type: 'test' },
    ];
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)                        // enumeration
        .mockResolvedValueOnce([{ id: 'sk', status: 'skip' }])  // chunk 1 (t1)
        .mockResolvedValueOnce([{ id: 'sk', status: 'skip' }])  // chunk 2 (t2)
        .mockResolvedValueOnce([{ id: 'sk', status: 'skip' }]), // chunk 3 (t3)
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, chunkSize: 1 });

    await runTests();

    const block = consoleSpy.mock.calls.map((c) => String(c[0])).at(-1);
    expect(block).toContain('Skipped: 1');
  });

  it("prints partial results when a chunk times out mid-run", async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handlers = [
      { id: 's1', name: 'Suite', type: 'suite' },
      { id: 't1', name: 't1', parent: 's1', type: 'test' },
      { id: 't2', name: 't2', parent: 's1', type: 'test' },
      { id: 't3', name: 't3', parent: 's1', type: 'test' },
    ];
    const timeoutError = new Error('Runtime.callFunctionOn timed out.');
    timeoutError.name = 'ProtocolError';
    const page = {
      goto: vi.fn(),
      evaluateOnNewDocument: vi.fn(),
      setViewport: vi.fn(),
      waitForSelector: vi.fn(),
      exposeFunction: vi.fn(),
      evaluate: vi.fn()
        .mockResolvedValueOnce(handlers)                             // enumeration
        .mockResolvedValueOnce([{ id: 't1', status: 'pass' }])       // chunk 1 ok
        .mockRejectedValueOnce(timeoutError),                        // chunk 2 hangs
    };
    const browser = createMockBrowser(page);
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      chunkSize: 1,
    });

    await expect(runTests()).rejects.toThrow('timed out');

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    const block = logs.find((l) => l.startsWith('--- Run complete ---'));
    expect(block).toBeDefined();
    expect(block).toContain('Passed: 1');
    const errors = errorSpy.mock.calls.map((c) => String(c[0]));
    expect(errors.some((e) => e.includes('protocolTimeout'))).toBe(true);
    expect(browser.close).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("runTests recording", () => {
  const recordConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    // Real config always carries one, and `undefined > 0` is false, so leaving
    // it out silently exempted every test here from the clip bound.
    maxClips: 20,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  let consoleSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations, so drop anything a previous test
    // queued on these two: a leaked throwing probe or a leaked stat size would
    // silently change what every later test exercises.
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("injects the snapshot flags before navigating, never after", async () => {
    // Order is the whole point. evaluateOnNewDocument runs before any script on
    // the page, so matchLayout sees the flags on first read. Doing this after
    // goto would set them too late and every snapshot would silently skip.
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.evaluateOnNewDocument).toHaveBeenCalled();
    expect(page.evaluateOnNewDocument.mock.invocationCallOrder[0])
      .toBeLessThan(page.goto.mock.invocationCallOrder[0]);
  });

  it("turns snapshots on and both modes off by default", async () => {
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    const [inject, flags] = page.evaluateOnNewDocument.mock.calls[0];
    expect(flags).toEqual({ update: false, ci: false, snapshots: true });

    // The injected function is serialised into the browser, so run it here
    // against a stand-in global to see what it actually sets.
    expect(runInjected(inject, flags)).toEqual({ __TWD_SNAPSHOTS__: true });
    expect(runInjected(inject, { update: true, ci: false })).toEqual({
      __TWD_SNAPSHOTS__: true,
      __TWD_UPDATE_SNAPSHOTS__: true,
    });
    expect(runInjected(inject, { update: false, ci: true })).toEqual({
      __TWD_SNAPSHOTS__: true,
      __TWD_SNAPSHOT_CI__: true,
    });
  });

  it("passes --update-snapshots and --ci through to the page", async () => {
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ updateSnapshots: true, ci: true });

    expect(page.evaluateOnNewDocument.mock.calls[0][1]).toEqual({ update: true, ci: true, snapshots: true });
  });

  it("does not touch any recording API when recording is disabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.addStyleTag).not.toHaveBeenCalled();
    expect(page.screencast).not.toHaveBeenCalled();
    // The viewport is no longer a recording-only concern: every run gets an
    // explicit one so layout snapshots are reproducible.
    expect(page.setViewport).toHaveBeenCalledWith({ width: 1280, height: 800 });
  });

  it("sets the viewport, injects framing and starts the screencast when enabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    const page = createMockPage({
      handlers: [
        { id: 's', name: 'Login', type: 'suite', children: ['1'] },
        { id: '1', name: 'shows error', type: 'test', parent: 's' },
      ],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.setViewport).toHaveBeenCalledWith(recordConfig.viewport);
    expect(page.addStyleTag).toHaveBeenCalled();
    expect(page.screencast).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringContaining('login-shows-error.mp4'),
        format: 'mp4',
        overwrite: true,
      })
    );
  });

  it("stops the recorder before closing the browser", async () => {
    const order = [];
    // stop() must resolve on a later tick, not synchronously. A synchronous
    // mock would keep this assertion green even if index.js dropped the await,
    // which in production is the un-awaited ffmpeg finalize that truncates the
    // file.
    const recorder = createMockRecorder(vi.fn(() => new Promise((resolve) => {
      setTimeout(() => {
        order.push('stop');
        resolve();
      }, 0);
    })));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
      recorder,
    });
    const browser = createMockBrowser(page);
    browser.close = vi.fn(() => { order.push('close'); });
    puppeteer.launch.mockResolvedValue(browser);

    await runTests();

    expect(order).toEqual(['stop', 'close']);
  });

  it("still stops the recorder when a chunk throws", async () => {
    const recorder = createMockRecorder();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      recorder,
    });
    page.evaluate = vi.fn()
      .mockResolvedValueOnce([{ id: '1', name: 'test1', type: 'test' }])
      .mockRejectedValue(new Error('boom'));
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('boom');

    expect(recorder.stop).toHaveBeenCalledTimes(1);
  });

  it("never starts a recorder when no test matches the filter", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await runTests({ testFilters: ['nothing matches this'] });

    expect(page.screencast).not.toHaveBeenCalled();
  });

  it("applies CLI record overrides over the config file", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: { ...recordConfig, enabled: false } });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ recordOverrides: { enabled: true, dir: './clips' } });

    expect(page.screencast).toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringContaining('clips') })
    );
  });

  it("stops the recorder exactly once when something throws after the success-path stop", async () => {
    // The window between the success-path stopRecorder() and browser.close():
    // coverage collection is the natural thing to throw in it. Without the
    // idempotency guard the catch path would stop an already-stopped recorder.
    const recorder = createMockRecorder();
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      coverage: true,
      record: recordConfig,
    });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      recorder,
    });
    page.evaluate = vi.fn()
      .mockResolvedValueOnce([{ id: '1', name: 'test1', type: 'test' }]) // enumeration
      .mockResolvedValueOnce([{ id: '1', status: 'pass' }])              // chunk run
      .mockRejectedValueOnce(new Error('coverage boom'));                // coverage read
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('coverage boom');

    expect(recorder.stop).toHaveBeenCalledTimes(1);
  });

  it("warns instead of claiming success when the artifact is empty", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 0 });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded'))).toBe(false);
    const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes('empty file'))).toBe(true);
    expect(warnings.some((w) => w.includes('repaints'))).toBe(true);
  });

  it("warns when the artifact was never created at all", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockImplementation(() => {
      const err = new Error('ENOENT: no such file or directory');
      err.code = 'ENOENT';
      throw err;
    });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded'))).toBe(false);
    const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes('empty file'))).toBe(true);
  });

  it("reports the recorded artifact when the file has bytes", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded 1 test(s) to'))).toBe(true);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  const threeHandlers = [
    { id: 's', name: 'Login', type: 'suite', children: ['1', '2', '3'] },
    { id: '1', name: 'shows an error', type: 'test', parent: 's' },
    { id: '2', name: 'accepts a password', type: 'test', parent: 's' },
    { id: '3', name: 'redirects home', type: 'test', parent: 's' },
  ];

  // Several matched tests and no explicit filename is what splitting needs, so
  // this is the page every clip-per-test case starts from. Each chunk answers
  // for its own ids, because in this mode a chunk is a single test.
  function threeTestPage({ recorder, statusFor, onChunk } = {}) {
    const page = createMockPage({ handlers: threeHandlers, recorder });
    page.evaluate = vi.fn()
      .mockResolvedValueOnce(threeHandlers)
      .mockImplementation(async (_fn, _retryCount, chunkIds) => {
        onChunk?.(chunkIds);
        return chunkIds.map((id) => (statusFor ? statusFor(id) : { id, status: 'pass' }));
      });
    return page;
  }

  it("starts one clip per test, each named after its own path", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    const page = threeTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    const paths = page.screencast.mock.calls.map(([options]) => String(options.path));
    expect(paths).toEqual([
      expect.stringContaining('login-shows-an-error.mp4'),
      expect.stringContaining('login-accepts-a-password.mp4'),
      expect.stringContaining('login-redirects-home.mp4'),
    ]);
    expect(new Set(paths).size).toBe(3);
    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs).toContain('Recorded 3 clip(s), one per test.');
  });

  it("finalises the open clip when maxFailures bails out mid-suite", async () => {
    // The bail breaks the chunk loop, so the clip the failing test was being
    // recorded into is only ever closed if finishClip runs before the break.
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      maxFailures: 1,
      record: recordConfig,
    });
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    const recorder = createMockRecorder();
    const page = threeTestPage({
      recorder,
      statusFor: (id) => ({ id, status: 'fail', error: 'boom' }),
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).resolves.toBe(true);

    expect(page.screencast).toHaveBeenCalledTimes(1);
    expect(recorder.stop).toHaveBeenCalledTimes(1);
    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded 1 test(s) to'))).toBe(true);
  });

  it("puts every clip in the shard report, where a single recording cannot fit", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    const page = threeTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 1, total: 1 } });

    const call = vi.mocked(fs.writeFileSync).mock.calls
      .find(([file]) => String(file).endsWith('run.json'));
    const shard = JSON.parse(call[1]).shards[0];
    expect(shard.recording).toBeNull();
    expect(shard.recordings.map((r) => r.file)).toEqual([
      expect.stringContaining('login-shows-an-error.mp4'),
      expect.stringContaining('login-accepts-a-password.mp4'),
      expect.stringContaining('login-redirects-home.mp4'),
    ]);
    expect(shard.recordings.every((r) => r.bytes === 17081)).toBe(true);
  });

  it("starts no further clips once the encoder has died, and says so once", async () => {
    // Without the guard every remaining test opens a clip whose stop() races the
    // 30s deadline, so a dead encoder costs maxClips × 30s instead of one stall.
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    const recorder = createMockRecorder(vi.fn(() => new Promise(() => {})));
    const page = threeTestPage({
      recorder,
      onChunk: (ids) => { if (ids[0] === '1') recorder.emit('end'); },
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).resolves.toBe(true);

    expect(page.screencast).toHaveBeenCalledTimes(1);
    // The tests keep running: a broken encoder must not swallow their results.
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['2']);
    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['3']);
    const stopped = errorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.startsWith('Recording stopped for the rest of the run.'));
    expect(stopped).toHaveLength(1);
  });
});

describe("runTests when the encoder dies", () => {
  const recordConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  let consoleSpy;
  let errorSpy;
  let warnSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Kills ffmpeg while the tests are still running, the way a rejected argument
  // does: stderr first, then the stream ends and stop() can never resolve again.
  function pageWithDyingEncoder({ stderr = 'Unable to parse option value "hybrid_fragmented"' } = {}) {
    const recorder = createMockRecorder(vi.fn(() => new Promise(() => {})));
    const page = createMockPage({ handlers: [{ id: '1', name: 'test1', type: 'test' }] });
    page.evaluate = vi.fn()
      .mockImplementationOnce(async () => [{ id: '1', name: 'test1', type: 'test' }])
      .mockImplementationOnce(async () => {
        const { logger } = vi.mocked(puppeteer.launch).mock.calls[0][0];
        logger('puppeteer:ffmpeg')(stderr);
        recorder.emit('end');
        return [{ id: '1', status: 'pass' }];
      });
    page.screencast = vi.fn().mockResolvedValue(recorder);
    return { page, recorder };
  }

  it("hands puppeteer a logger while recording, so ffmpeg's stderr is reachable", async () => {
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(puppeteer.launch).toHaveBeenCalledWith(
      expect.objectContaining({ logger: expect.any(Function) })
    );
  });

  it("returns without hanging when stop() can never resolve", async () => {
    // The regression this whole change exists for. puppeteer's stop() waits on a
    // 'close' event that already fired, so awaiting it never returns; the run
    // that found this burned a CI job's remaining minutes here after every test
    // had already passed. If runTests awaits it again, this test times out.
    const { page } = pageWithDyingEncoder();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();
  });

  it("fails the run when the encoder died, even though every test passed", async () => {
    const { page } = pageWithDyingEncoder();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await expect(runTests()).resolves.toBe(true);
  });

  it("prints ffmpeg's own error instead of leaving it to a wrapper script", async () => {
    const { page } = pageWithDyingEncoder({ stderr: "Unknown encoder 'libvpx-vp9'" });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    const printed = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(printed).toMatch(/Unknown encoder 'libvpx-vp9'/);
  });

  it("does not claim a recording it did not finish", async () => {
    const { page } = pageWithDyingEncoder();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded'))).toBe(false);
  });

  it("does not convert a recording whose encoder died", async () => {
    const { page } = pageWithDyingEncoder();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(transcodeForPlayback).not.toHaveBeenCalled();
  });

  it("still surfaces ffmpeg's error when something else throws afterwards", async () => {
    // A dead encoder can disrupt the run that follows it. Reporting only the
    // downstream error would leave the actual first cause unmentioned.
    const recorder = createMockRecorder(vi.fn(() => new Promise(() => {})));
    const page = createMockPage({ handlers: [{ id: '1', name: 'test1', type: 'test' }] });
    page.evaluate = vi.fn()
      .mockImplementationOnce(async () => [{ id: '1', name: 'test1', type: 'test' }])
      .mockImplementationOnce(async () => {
        const { logger } = vi.mocked(puppeteer.launch).mock.calls[0][0];
        logger('puppeteer:ffmpeg')('Error while filtering: Invalid argument');
        recorder.emit('end');
        throw new Error('Navigation timeout');
      });
    page.screencast = vi.fn().mockResolvedValue(recorder);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await expect(runTests()).rejects.toThrow('Navigation timeout');

    const printed = errorSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(printed).toMatch(/Error while filtering: Invalid argument/);
    expect(printed).toMatch(/Navigation timeout/);
  });

  it("still closes the browser after a dead encoder", async () => {
    const { page } = pageWithDyingEncoder();
    const browser = createMockBrowser(page);
    puppeteer.launch.mockResolvedValue(browser);

    await runTests();

    expect(browser.close).toHaveBeenCalled();
  });
});

describe("runTests recording playback conversion", () => {
  const recordConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  let consoleSpy;
  let warnSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    vi.mocked(fs.statSync).mockReturnValue({ size: 17081 });
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function passingPage() {
    return createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
  }

  it("converts the finished mp4 so it plays outside Chrome", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    puppeteer.launch.mockResolvedValue(createMockBrowser(passingPage()));

    await runTests();

    expect(transcodeForPlayback).toHaveBeenCalledWith(
      'ffmpeg',
      expect.stringContaining('test1.mp4')
    );
  });

  it("reports the size after conversion, not the size before it", async () => {
    // The conversion replaces the file and measurably shrinks it, so a size read
    // before the swap would report bytes that are no longer on disk.
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync)
      .mockReturnValueOnce({ size: 202805 })
      .mockReturnValue({ size: 49222 });
    puppeteer.launch.mockResolvedValue(createMockBrowser(passingPage()));

    await runTests({ shard: { index: 1, total: 1 } });

    const written = vi.mocked(fs.writeFileSync).mock.calls.map((c) => String(c[1])).join('');
    expect(written).toContain('49222');
  });

  it("keeps the recording and warns when conversion is not possible", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: false, reason: "Unknown encoder 'libx264'" });
    puppeteer.launch.mockResolvedValue(createMockBrowser(passingPage()));

    await expect(runTests()).resolves.toBe(false);

    const warnings = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnings).toMatch(/libx264/);
    expect(warnings).toMatch(/VLC/);
    const logs = consoleSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.startsWith('Recorded'))).toBe(true);
  });

  it("does not convert an empty recording", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(fs.statSync).mockReturnValue({ size: 0 });
    puppeteer.launch.mockResolvedValue(createMockBrowser(passingPage()));

    await runTests();

    expect(transcodeForPlayback).not.toHaveBeenCalled();
  });

  it("leaves webm alone, where VP9 is the expected codec", async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: { ...recordConfig, format: 'webm' },
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(passingPage()));

    await runTests();

    expect(transcodeForPlayback).not.toHaveBeenCalled();
  });
});

describe("runTests ffmpeg probe", () => {
  const recordConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("probes for ffmpeg when recording is enabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(assertFfmpegCapable).toHaveBeenCalledWith('ffmpeg', 'mp4');
  });

  it("passes a configured ffmpegPath to the probe", async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: { ...recordConfig, ffmpegPath: '/opt/homebrew/bin/ffmpeg' },
    });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(assertFfmpegCapable).toHaveBeenCalledWith('/opt/homebrew/bin/ffmpeg', 'mp4');
  });

  it("does not probe for ffmpeg when recording is disabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(assertFfmpegCapable).not.toHaveBeenCalled();
  });

  it("fails before launching the browser when ffmpeg is missing", async () => {
    // The whole point of the pre-flight probe: no wasted launch + navigation
    // before the user learns ffmpeg is not installed.
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: recordConfig });
    vi.mocked(assertFfmpegCapable).mockImplementation(() => {
      throw new Error('Recording requires ffmpeg, which was not found.');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('Recording requires ffmpeg');

    expect(puppeteer.launch).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe("runTests pre-roll and post-roll", () => {
  const rollConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    preRoll: 250,
    postRoll: 500,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // An earlier describe's restoreAllMocks puts these back to their real
    // implementations, so neuter them again or the probe actually shells out
    // and holdFinalFrame actually drives page.evaluate.
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(holdOpeningFrame).mockReset();
    vi.mocked(holdFinalFrame).mockReset();
    vi.mocked(fs.statSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function passingPage(recorder) {
    return createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
      recorder,
    });
  }

  it("holds the opening frame after starting the recorder", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: rollConfig });
    const page = passingPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(holdOpeningFrame).toHaveBeenCalledWith(250);
  });

  it("holds the final frame before the recorder is stopped", async () => {
    const order = [];
    vi.mocked(holdFinalFrame).mockImplementation(() => { order.push('hold'); });
    const recorder = createMockRecorder(vi.fn(() => new Promise((resolve) => setTimeout(() => {
      order.push('stop');
      resolve();
    }, 0))));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: rollConfig });
    const page = passingPage(recorder);
    const browser = createMockBrowser(page);
    browser.close = vi.fn(() => { order.push('close'); });
    puppeteer.launch.mockResolvedValue(browser);

    await runTests();

    // The hold is what gets the last test's result into the video, so it has to
    // land before stop(), and stop() before close().
    expect(order).toEqual(['hold', 'stop', 'close']);
    expect(holdFinalFrame).toHaveBeenCalledWith(page, 500);
  });

  it("does neither when recording is disabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    const page = passingPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(holdOpeningFrame).not.toHaveBeenCalled();
    expect(holdFinalFrame).not.toHaveBeenCalled();
  });
});

describe("runTests pacing", () => {
  const paceConfig = {
    enabled: true,
    dir: './twd-artifacts',
    filename: null,
    format: 'mp4',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    fps: 30,
    speed: 1,
    pace: 500,
    preRoll: 0,
    postRoll: 500,
    hideSidebar: true,
    ffmpegPath: 'ffmpeg',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // An earlier describe's restoreAllMocks puts these back to their real
    // implementations, so neuter them again.
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(holdOpeningFrame).mockReset();
    vi.mocked(holdFinalFrame).mockReset();
    vi.mocked(fs.statSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function pacedPage(applied = 500) {
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    // Enumeration, then the setPace evaluate, then the chunk.
    page.evaluate = vi.fn()
      .mockResolvedValueOnce([{ id: '1', name: 'test1', type: 'test' }])
      .mockResolvedValueOnce(applied)
      .mockResolvedValue([{ id: '1', status: 'pass' }]);
    return page;
  }

  it("sets the pace in the page when recording with a pace", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: paceConfig });
    const page = pacedPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 500);
  });

  it("does not set a pace when record.pace is 0", async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: { ...paceConfig, pace: 0 },
    });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.evaluate).not.toHaveBeenCalledWith(expect.any(Function), 0);
  });

  it("lets a --record-pace 0 override beat a configured pace", async () => {
    // The override path, which is where the flag was lost. Not a re-test of the
    // parser: this pins the merge, where dropping a falsy override would put
    // the 300ms default back and make the flag a silent no-op again.
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: paceConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ recordOverrides: { pace: 0 } });

    // Enumeration and the chunk run, and no setPace call between them.
    expect(page.evaluate).not.toHaveBeenCalledWith(expect.any(Function), 500);
    expect(page.evaluate).not.toHaveBeenCalledWith(expect.any(Function), 0);
  });

  it("does not set a pace when recording is disabled", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    const page = createMockPage({
      handlers: [{ id: '1', name: 'test1', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.evaluate).not.toHaveBeenCalledWith(expect.any(Function), 500);
  });

  it("warns when twd-js clamps the requested pace", async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: { ...paceConfig, pace: 99999 },
    });
    const page = pacedPage(5000);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('5000'));
  });

  it("degrades to an unpaced recording when twd-js has no pacing hook", async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: paceConfig });
    // An older twd-js: the in-page function returns null rather than a number.
    const page = pacedPage(null);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    const hasFailures = await runTests();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('twd-js 1.9.0 or newer'));
    // The run still completes and still records; only the pacing is lost.
    expect(hasFailures).toBe(false);
  });

});

describe('runTests sharding', () => {
  function fourTests() {
    return {
      handlers: [
        { id: '1', name: 'a', type: 'test' },
        { id: '2', name: 'b', type: 'test' },
        { id: '3', name: 'c', type: 'test' },
        { id: '4', name: 'd', type: 'test' },
      ],
      testStatus: [{ id: '2', status: 'pass' }, { id: '4', status: 'pass' }],
    };
  }

  function runJson() {
    const call = vi.mocked(fs.writeFileSync).mock.calls
      .find(([file]) => String(file).endsWith('run.json'));
    return call ? JSON.parse(call[1]) : null;
  }

  // runJson() and the not.toHaveBeenCalled() assertions read fs call history, so
  // this block cannot inherit another describe's. loadConfig has to be re-stubbed
  // too: clearAllMocks keeps implementations, so without this the previous block's
  // recording-enabled config (with a pace) leaks in.
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    // clearAllMocks keeps implementations, so a previous test's
    // mockImplementation(() => { throw ... }) on writeFileSync would leak.
    vi.mocked(fs.writeFileSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Round-robin: shard 2 of 2 takes the odd indices, i.e. the 2nd and 4th ids.
  it('runs only its round-robin slice', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 2, total: 2 } });

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['2', '4']);
  });

  it('writes a run report to the default report dir', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 2, total: 2 } });

    expect(fs.mkdirSync).toHaveBeenCalledWith(path.resolve('./.twd/report'), { recursive: true });
    const report = runJson();
    expect(report.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(report.shards[0]).toMatchObject({ index: 2, total: 2, executed: 2 });
    expect(report.discovery.totalTests).toBe(4);
    expect(report.tests.map((t) => t.id)).toEqual(['2', '4']);
  });

  // path is resolved here, in the shard that ran the test, because twd-js ids
  // are random per page load: shard 2's ids do not exist in the handler map a
  // merged report keeps, so the merged summary could not name these tests
  // otherwise. index is the cross-shard identity — the same number in every
  // shard, unlike the id.
  it('stamps each result with its resolved path and its position in the order', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 2, total: 2 } });

    const tests = runJson().tests;
    expect(tests[0]).toMatchObject({ id: '2', status: 'pass', path: 'b', index: 1, attempts: 1 });
    expect(tests[1]).toMatchObject({ id: '4', status: 'pass', path: 'd', index: 3, attempts: 1 });
  });

  // The fingerprint is over paths, not ids, so two shards of the same suite
  // agree on it even though their browsers minted entirely different ids. With
  // ids it could never match and merge rejected every correct sharded run.
  it('fingerprints identically across shards whose ids differ', async () => {
    const { handlers, testStatus } = fourTests();
    const first = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(first));
    await runTests({ shard: { index: 1, total: 2 } });
    const shardOne = runJson().discovery.fingerprint;

    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    // Same suite, same order, all-new ids — exactly what a second browser does.
    const relabeled = handlers.map((h) => ({ ...h, id: `x${h.id}` }));
    const second = createMockPage({ handlers: relabeled, testStatus: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(second));
    await runTests({ shard: { index: 2, total: 2 } });

    expect(runJson().discovery.fingerprint).toBe(shardOne);
  });

  it('honors --report-dir', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 1, total: 1 }, reportDir: './out' });

    expect(fs.mkdirSync).toHaveBeenCalledWith(path.resolve('./out'), { recursive: true });
  });

  it('writes a report on a plain run', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();

    const report = runJson();
    expect(report.schemaVersion).toBe(REPORT_SCHEMA_VERSION);
    expect(report.outcome).toBe('passed');
    expect(report.shards[0]).toMatchObject({ index: 1, total: 1 });
    expect(report.run.url).toBe('http://localhost:5173');
  });

  it('writes html and markdown by default', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));

    await runTests();

    const written = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(written.some((f) => f.endsWith('index.html'))).toBe(true);
    expect(written.some((f) => f.endsWith('summary.md'))).toBe(true);
  });

  it('cleans only owned entries before the run', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));
    // cleanReportDir only acts on a folder that already looks like a twd
    // report (run.json present); simulate one left by an earlier run.
    vi.mocked(fs.readdirSync).mockReturnValue(['run.json']);

    await runTests();

    const removed = vi.mocked(fs.rmSync).mock.calls.map(([f]) => path.basename(String(f)));
    expect(removed).toEqual(expect.arrayContaining(['run.json', 'index.html', 'summary.md', 'recordings', 'snapshots']));
    expect(removed).not.toContain('report');
  });

  // A report failure is a console.warn and must never change the exit code:
  // cleanReportDir's own rmSync calls are unguarded, so the guard has to live
  // at the call site, not inside cleanReportDir.
  it('warns but keeps running when the report folder cannot be cleaned', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    // Otherwise cleanReportDir sees no run.json and returns before ever
    // calling rmSync, and this test would exercise nothing.
    vi.mocked(fs.readdirSync).mockReturnValue(['run.json']);
    vi.mocked(fs.rmSync).mockImplementation(() => {
      const err = new Error('EPERM: operation not permitted');
      err.code = 'EPERM';
      throw err;
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await runTests();

    expect(result).toBe(false);
    const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes('could not clean the report folder') && w.includes('EPERM'))).toBe(true);
    warnSpy.mockRestore();
  });

  it('marks the report failed when a test failed', async () => {
    const { handlers } = fourTests();
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'fail', error: 'x' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    expect(await runTests()).toBe(true);
    expect(runJson().outcome).toBe('failed');
  });

  it('ends the run-complete block with the report path', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));

    await runTests();

    const block = vi.mocked(console.log).mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('--- Run complete'));
    expect(block.split('\n').at(-1)).toBe('  Report: .twd/report/index.html');
  });

  it('writes nothing and cleans nothing with --no-report', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));

    await runTests({ noReport: true });

    expect(runJson()).toBeNull();
    expect(fs.rmSync).not.toHaveBeenCalled();
  });

  it('honours "report": false', async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, report: false });
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));

    await runTests();

    expect(runJson()).toBeNull();
  });

  // merge needs every shard's artifact to explain a gap, so a sharded run
  // always writes its report even when --no-report / "report": false ask
  // it not to.
  it('always writes a report when sharded, even with --no-report', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await runTests({ shard: { index: 1, total: 1 }, noReport: true });

    expect(runJson()).not.toBeNull();
    const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warnings.some((w) => w.includes('--shard always writes a report'))).toBe(true);
    warnSpy.mockRestore();
  });

  it('defaults recordings into the report folder', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: { enabled: true, dir: null, format: 'mp4', viewport: { width: 1280, height: 1600 }, pace: 0 },
    });
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(fs.statSync).mockReturnValue({ size: 100 });

    await runTests();

    const [options] = page.screencast.mock.calls[0];
    expect(options.path).toContain(path.join('.twd', 'report', 'recordings'));
  });

  // 3 tests across 4 shards leaves the fourth with nothing to run. It must
  // still write a valid report, or merge sees a gap it cannot explain.
  it('writes a valid empty report when its slice is empty', async () => {
    const handlers = [
      { id: '1', name: 'a', type: 'test' },
      { id: '2', name: 'b', type: 'test' },
      { id: '3', name: 'c', type: 'test' },
    ];
    const page = createMockPage({ handlers, testStatus: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    const hasFailures = await runTests({ shard: { index: 4, total: 4 } });

    expect(hasFailures).toBe(false);
    const report = runJson();
    expect(report.tests).toEqual([]);
    expect(report.shards[0]).toMatchObject({ index: 4, total: 4, executed: 0, failed: 0 });
    // The fingerprint still covers the whole suite, so an empty shard merges
    // cleanly with the three that ran something.
    expect(report.discovery.totalTests).toBe(3);
  });

  // Filters resolve first, then the filtered list is sharded. A filtered run's
  // coverage is a misleading project-wide number, sharded or not.
  it('skips coverage when a filter is combined with a shard', async () => {
    const { handlers, testStatus } = fourTests();
    const page = createMockPage({ handlers, testStatus });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, coverage: true });

    await runTests({ shard: { index: 1, total: 2 }, testFilters: ['a'] });

    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.endsWith('coverage.json'))).toBe(false);
    expect(runJson().shards[0].coverageFile).toBeNull();
    expect(runJson().selection.filters).toEqual(['a']);
  });

  // Filters resolve first, so the shards divide the filtered list, and that is
  // the count executed + notRun has to add up to. Recording the unfiltered
  // total instead made merge print a shard-slicing warning on a correct run.
  it('records the filtered count as the selection the shards divided', async () => {
    const { handlers } = fourTests();
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ shard: { index: 1, total: 2 }, testFilters: ['a'] });

    const report = runJson();
    expect(report.discovery.totalTests).toBe(4);
    expect(report.selection.selectedTests).toBe(1);
    expect(report.shards[0].executed + report.shards[0].notRun)
      .toBe(report.selection.selectedTests);
  });

  it('writes an interrupted report when the dev server is down', async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    const bootError = new Error('net::ERR_CONNECTION_REFUSED at http://localhost:5173');
    page.goto = vi.fn().mockRejectedValue(bootError);
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('ERR_CONNECTION_REFUSED');

    const report = runJson();
    expect(report.outcome).toBe('interrupted');
    expect(report.error.message).toContain('ERR_CONNECTION_REFUSED');
    expect(report.error.diagnostic).toContain('Is your dev server running?');
    expect(report.tests).toEqual([]);
  });

  it('keeps partial results in an interrupted report', async () => {
    const { handlers } = fourTests();
    const page = createMockPage({ handlers });
    page.evaluate = vi.fn()
      .mockResolvedValueOnce(handlers)
      .mockResolvedValueOnce([{ id: '1', status: 'pass' }])
      .mockRejectedValue(new Error('Runtime.callFunctionOn timed out'));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, chunkSize: 1 });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('timed out');

    expect(runJson().tests.map((t) => t.status)).toEqual(['pass']);
  });

  it('still throws the original error when the report cannot be written', async () => {
    const page = createMockPage({ handlers: [], testStatus: [] });
    page.goto = vi.fn().mockRejectedValue(new Error('boom'));
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(fs.writeFileSync).mockImplementation(() => { throw new Error('EACCES'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow('boom');
    expect(warn.mock.calls.some(([m]) => String(m).includes('could not write the run report: EACCES'))).toBe(true);
  });

  it('keeps the exit code when the report cannot be written', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));
    vi.mocked(fs.writeFileSync).mockImplementation(() => { throw new Error('EACCES'); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await runTests()).toBe(false);
  });

  it('writes an interrupted report when a typed filter matched nothing', async () => {
    const { handlers, testStatus } = fourTests();
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(createMockPage({ handlers, testStatus })));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(await runTests({ testFilters: ['nope'] })).toBe(true);
    expect(runJson().outcome).toBe('interrupted');
    expect(runJson().error.message).toContain('No tests matched filter(s): "nope"');
    // allTestIds has to be resolved before this early return, not after it, or
    // discovery.totalTests reads 0 on a suite that plainly registered 4 tests.
    expect(runJson().discovery.totalTests).toBe(4);
  });

  it('writes a passed empty report when no tests changed', async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: [] });

    expect(await runTests({ changedSince: 'origin/main' })).toBe(false);
    expect(puppeteer.launch).not.toHaveBeenCalled();
    expect(runJson()).toMatchObject({ outcome: 'passed', tests: [] });
  });
});

describe('runTests non-regression: non-sharded behavior is unchanged', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The !hasFailures coverage gate is relaxed only for sharded runs. A plain
  // failing run must still write nothing, exactly as in 1.4.0.
  it('writes no coverage when a non-sharded run fails', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'fail', error: 'boom' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, coverage: true });

    await runTests();

    // The report folder itself still gets written; only coverage is skipped.
    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.includes('.nyc_output') || f.endsWith('coverage.json'))).toBe(false);
  });

  // The successful coverage write. Splitting its if/else apart is the most
  // delicate edit in the sharding change and nothing else exercised this block,
  // so pin the destination: nyc reads .nyc_output/out.json by default.
  it('still writes coverage to .nyc_output/out.json when a non-sharded run passes', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, coverage: true });

    await runTests();

    // The report folder also writes its own files now; only the coverage
    // destination is pinned here.
    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    const coverageFile = files.find((f) => f.includes('.nyc_output'));
    expect(coverageFile).toBeDefined();
    expect(coverageFile.endsWith('out.json')).toBe(true);
  });

  // Likewise the early-stop contract skip.
  it('still skips contract validation when a non-sharded run stops early', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'fail', error: 'boom' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, maxFailures: 1, contracts: [{ source: 'api.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);

    await runTests();

    expect(validateMocks).not.toHaveBeenCalled();
  });

  // The twd-js version hint gained a `&& !sharded` gate. A plain run with
  // contracts configured and nothing collected really may be running a twd-js
  // that cannot collect, so it must still say so.
  it('still hints at twd-js when a non-sharded run collects no mocks', async () => {
    const log = vi.spyOn(console, 'log');
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, contracts: [{ source: 'api.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests();

    expect(log.mock.calls.flat().join('\n')).toContain('No mocks collected');
  });

  // The markdown report gained a `&& !sharded` gate. A plain run must still
  // write it, and this is the only test that executes that block at all.
  it('still writes the contract markdown report on a non-sharded run', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      contracts: [{ source: 'api.json' }],
      contractReportPath: './contract-report.md',
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests();

    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.endsWith('contract-report.md'))).toBe(true);
  });
});

describe('runTests sharded behavior changes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.mocked(assertFfmpegCapable).mockReset();
    vi.mocked(transcodeForPlayback).mockReset();
    vi.mocked(transcodeForPlayback).mockReturnValue({ ok: true });
    vi.mocked(fs.statSync).mockReset();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes coverage for a sharded run that fails', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'fail', error: 'boom' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, coverage: true });

    await runTests({ shard: { index: 1, total: 1 } });

    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.endsWith('coverage.json'))).toBe(true);
    // Never the path nyc reads by default: a shard's partial coverage there
    // would masquerade as the whole run's.
    expect(files.some((f) => f.includes('.nyc_output'))).toBe(false);
  });

  // Every shard would overwrite the others with a fraction of the picture, so
  // the markdown report is merge's job. The run.json still gets written.
  it('writes no contract markdown report when sharded', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      contracts: [{ source: 'api.json' }],
      contractReportPath: './contract-report.md',
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests({ shard: { index: 1, total: 1 } });

    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.endsWith('contract-report.md'))).toBe(false);
    expect(files.some((f) => f.endsWith('run.json'))).toBe(true);
  });

  // A shard whose slice exercised no mocks — and any shard with an empty slice —
  // collects nothing, which is normal. Printing the twd-js version hint there
  // advertises a problem that does not exist, on the happy path of every
  // sharded CI run.
  it('does not hint at twd-js when a sharded run collects no mocks', async () => {
    const log = vi.spyOn(console, 'log');
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'pass' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, contracts: [{ source: 'api.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests({ shard: { index: 1, total: 2 } });

    expect(log.mock.calls.flat().join('\n')).not.toContain('No mocks collected');
    // Still validated what it did collect — only the hint is suppressed.
    expect(validateMocks).toHaveBeenCalled();
  });

  it('validates contracts on a sharded early stop and marks them partial', async () => {
    const handlers = [{ id: '1', name: 'a', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [{ id: '1', status: 'fail', error: 'boom' }] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, maxFailures: 1, contracts: [{ source: 'api.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [{ alias: 'a' }], skipped: [] });
    vi.mocked(printContractReport).mockReturnValue(false);

    await runTests({ shard: { index: 1, total: 1 } });

    expect(validateMocks).toHaveBeenCalled();
    const call = vi.mocked(fs.writeFileSync).mock.calls
      .find(([file]) => String(file).endsWith('run.json'));
    const report = JSON.parse(call[1]);
    expect(report.contracts).toMatchObject({ configured: true, partial: true });
    expect(report.contracts.results).toEqual([{ alias: 'a' }]);
  });
});

// The in-page onFail is serialised into the browser, so the suite never runs it
// by mocking page.evaluate. These drive the real callback directly against a
// stub runner: it is the only place the diagnostics hand-off is observable.
describe("in-page onFail diagnostics hand-off", () => {
  let savedWindow;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    savedWindow = global.window;
  });

  afterEach(() => {
    global.window = savedWindow;
    vi.restoreAllMocks();
  });

  // Runs the function twd-cli hands to page.evaluate, with a stub
  // window.__testRunner that fails one test.
  async function runInPageFn(failingTest) {
    const handlers = [{ id: 't1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    await runTests();

    // call 0 is the enumeration pass; call 1 is the first chunk run.
    const [inPageFn, retryCount, chunkIds] = page.evaluate.mock.calls[1];

    global.window = {
      location: { href: 'http://localhost:5173/cg-1/settings/catalog' },
      __testRunner: class {
        constructor(callbacks) { this.callbacks = callbacks; }
        async runByIds() { this.callbacks.onFail(failingTest, new Error('boom')); }
      },
    };

    return inPageFn(retryCount, chunkIds);
  }

  it("carries the raw snapshot out on the failure entry", async () => {
    const diagnostics = {
      location: '/cg-1/settings/catalog',
      mockRules: { registered: 7, triggered: 6, untriggered: ['catalog'] },
    };

    const result = await runInPageFn({ id: 't1', diagnostics });

    expect(result).toEqual([{
      id: 't1',
      status: 'fail',
      diagnostics,
      error: 'boom (at http://localhost:5173/cg-1/settings/catalog)',
    }]);
  });

  it("times each test from onStart to its result", async () => {
    const handlers = [{ id: 't1', name: 'test1', type: 'test' }];
    const page = createMockPage({ handlers, testStatus: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    await runTests();
    const [inPageFn, retryCount, chunkIds] = page.evaluate.mock.calls[1];

    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    global.window = {
      location: { href: 'http://localhost:5173/' },
      __testRunner: class {
        constructor(callbacks) { this.callbacks = callbacks; }
        async runByIds() {
          this.callbacks.onStart({ id: 'a' });
          now += 250;
          this.callbacks.onPass({ id: 'a' });
          this.callbacks.onStart({ id: 'b' });
          now += 1200.4;
          this.callbacks.onFail({ id: 'b' }, new Error('boom'));
          this.callbacks.onSkip({ id: 'c' });
        }
      },
    };

    const result = await inPageFn(retryCount, chunkIds);

    expect(result.map((r) => r.durationMs)).toEqual([250, 1200, undefined]);
  });

  // twd-js 1.9.0 and earlier hang nothing off the handler. The entry must still
  // be well-formed, and the error text unchanged.
  it("leaves the entry intact when twd-js sends no snapshot", async () => {
    const result = await runInPageFn({ id: 't1' });

    expect(result[0].diagnostics).toBeUndefined();
    expect(result[0].error).toBe('boom (at http://localhost:5173/cg-1/settings/catalog)');
  });
});


describe("runTests --changed-since", () => {
  let consoleSpy;
  let errorSpy;

  const handlers = [
    { id: '1', name: 'adds a todo', type: 'test' },
    { id: '2', name: 'removes a todo', type: 'test' },
    { id: '3', name: 'shows the empty state', type: 'test' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.mocked(resolveChangedTitles).mockReset();
    vi.mocked(clearFailureCaptures).mockReset();
    vi.mocked(listFailureCaptures).mockReset().mockReturnValue([]);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function pageWith(testStatus) {
    return createMockPage({ handlers, testStatus });
  }

  it("resolves the ref against the working directory", async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: ['adds a todo'], files: ['a'], base: 'b' });
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([{ id: '1', status: 'pass' }])));

    await runTests({ changedSince: 'origin/main' });

    expect(resolveChangedTitles).toHaveBeenCalledWith('origin/main', process.cwd());
  });

  it("runs only the tests the branch changed", async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({
      titles: ['adds a todo', 'removes a todo'],
      files: ['a'],
      base: 'b',
    });
    const page = pageWith([{ id: '1', status: 'pass' }, { id: '2', status: 'pass' }]);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ changedSince: 'origin/main' });

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['1', '2']);
  });

  it("exits 0 and never opens a browser when the branch changed no tests", async () => {
    // "This branch changed no tests" is a normal CI outcome, not a failure.
    // Deciding it before launch also means the run needs no dev server at all,
    // which is the other step this deletes from every caller's workflow.
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: [], files: [], base: 'b' });

    await expect(runTests({ changedSince: 'origin/main' })).resolves.toBe(false);

    expect(puppeteer.launch).not.toHaveBeenCalled();
    const logs = consoleSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logs).toMatch(/no tests changed/i);
    expect(logs).toMatch(/origin\/main/);
  });

  // A leftover ".failed.png" from an earlier run must not leak into a report
  // this run never wrote a capture for. listFailureCaptures below stands in
  // for the real directory listing: it "sees" the stale capture only until
  // clearFailureCaptures has run, exactly as the real filesystem would.
  it("clears stale snapshot captures before a zero-match report, not just before navigation", async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: [], files: [], base: 'b' });
    vi.mocked(listFailureCaptures).mockImplementation(() =>
      (vi.mocked(clearFailureCaptures).mock.calls.length > 0
        ? []
        : [{ name: 'stale', path: '/x/stale.failed.png' }])
    );

    await runTests({ changedSince: 'origin/main' });

    expect(clearFailureCaptures).toHaveBeenCalled();
    const call = vi.mocked(fs.writeFileSync).mock.calls.find(([f]) => String(f).endsWith('run.json'));
    const report = JSON.parse(String(call[1]));
    expect(report.snapshots).toEqual([]);
  });

  it("exits 0 when the changed titles match no registered test", async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({
      titles: ['a test that is not registered'],
      files: ['a'],
      base: 'b',
    });
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([])));

    await expect(runTests({ changedSince: 'origin/main' })).resolves.toBe(false);

    // allTestIds has to be resolved before this early return, not after it, or
    // discovery.totalTests reads 0 on a suite that plainly registered 3 tests.
    const call = vi.mocked(fs.writeFileSync).mock.calls.find(([f]) => String(f).endsWith('run.json'));
    const report = JSON.parse(String(call[1]));
    expect(report.discovery.totalTests).toBe(3);
  });

  it("runs the union of --changed-since and --test", async () => {
    // Filters already OR together, so there is no precedence rule to remember
    // and --test stays usable to add one extra test to a branch's own.
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: ['adds a todo'], files: ['a'], base: 'b' });
    const page = pageWith([{ id: '1', status: 'pass' }, { id: '3', status: 'pass' }]);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ changedSince: 'origin/main', testFilters: ['empty state'] });

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['1', '3']);
  });

  it("still warns about a --test filter that matched nothing", async () => {
    // A typed filter is an assertion by the user, so a typo stays visible.
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: ['adds a todo'], files: ['a'], base: 'b' });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([{ id: '1', status: 'pass' }])));

    await runTests({ changedSince: 'origin/main', testFilters: ['typo-no-match'] });

    const warnings = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnings).toMatch(/typo-no-match/);
  });

  it("does not warn about computed titles that matched nothing", async () => {
    // A changed title the suite does not register is normal and not actionable;
    // warning about it would be noise on every run.
    vi.mocked(resolveChangedTitles).mockReturnValue({
      titles: ['adds a todo', 'a helper that is not a twd test'],
      files: ['a'],
      base: 'b',
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([{ id: '1', status: 'pass' }])));

    await runTests({ changedSince: 'origin/main' });

    const warnings = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnings).not.toMatch(/a helper that is not a twd test/);
  });

  it("keeps exit 1 for a --test filter that matched nothing on its own", async () => {
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([])));

    await expect(runTests({ testFilters: ['nothing matches'] })).resolves.toBe(true);
  });

  it("fails before launching when the ref is not in the clone", async () => {
    vi.mocked(resolveChangedTitles).mockImplementation(() => {
      throw new Error('origin/main is not in this clone. set `fetch-depth: 0`');
    });

    await expect(runTests({ changedSince: 'origin/main' })).rejects.toThrow(/fetch-depth: 0/);
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it("filters a recorded run too, and names the clip after the one test left", async () => {
    // This is a filter, not a recording feature. It just happens that recording
    // is where running the whole suite hurts most: an unfiltered recorded run is
    // several times longer than the part a reviewer wants.
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: ['adds a todo'], files: ['a'], base: 'b' });
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: {
        enabled: true,
        dir: './twd-artifacts',
        filename: null,
        format: 'mp4',
        viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
        fps: 30,
        speed: 1,
        hideSidebar: true,
        ffmpegPath: 'ffmpeg',
      },
    });
    vi.mocked(fs.statSync).mockReturnValue({ size: 4096 });
    const page = pageWith([{ id: '1', status: 'pass' }]);
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ changedSince: 'origin/main' });

    expect(page.evaluate).toHaveBeenCalledWith(expect.any(Function), 2, ['1']);
    expect(page.screencast).toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringContaining('adds-a-todo.mp4') })
    );
  });

  it("does not touch git when the flag is absent", async () => {
    puppeteer.launch.mockResolvedValue(createMockBrowser(pageWith([{ id: '1', status: 'pass' }])));

    await runTests();

    expect(resolveChangedTitles).not.toHaveBeenCalled();
  });
});

describe("runTests CPU throttling", () => {
  let logSpy;

  const oneTestPage = (overrides = {}) => createMockPage({
    handlers: [{ id: '1', name: 'test1', type: 'test' }],
    testStatus: [{ id: '1', status: 'pass' }],
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("throttles the page before navigating, so the app boots throttled too", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6 });
    const page = oneTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.emulateCPUThrottling).toHaveBeenCalledWith(6);
    expect(page.emulateCPUThrottling.mock.invocationCallOrder[0])
      .toBeLessThan(page.goto.mock.invocationCallOrder[0]);
  });

  it("does not touch throttling when the config has no cpuThrottle", async () => {
    const page = oneTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.emulateCPUThrottling).not.toHaveBeenCalled();
  });

  it("does not touch throttling at the default of 1", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 1 });
    const page = oneTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.emulateCPUThrottling).not.toHaveBeenCalled();
  });

  it("lets --cpu-throttle override the config", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6 });
    const page = oneTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ cpuThrottle: 2 });

    expect(page.emulateCPUThrottling).toHaveBeenCalledTimes(1);
    expect(page.emulateCPUThrottling).toHaveBeenCalledWith(2);
  });

  it("lets --cpu-throttle 1 run a throttled config at full speed", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6 });
    const page = oneTestPage();
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await runTests({ cpuThrottle: 1 });

    expect(page.emulateCPUThrottling).not.toHaveBeenCalled();
  });

  it.each([0, 0.5, 'fast'])("refuses a configured cpuThrottle of %j before launching the browser", async (value) => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: value });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests()).rejects.toThrow(/Invalid "cpuThrottle" in twd\.config\.json/);

    expect(puppeteer.launch).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("refuses a bad configured rate even when the flag overrides it", async () => {
    // Otherwise the config is only checked on the runs nobody passes a flag
    // to, which is CI, which is where finding out is most expensive.
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 0 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests({ cpuThrottle: 4 })).rejects.toThrow(/Invalid "cpuThrottle"/);

    expect(puppeteer.launch).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("says the run is throttled before it navigates", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6 });
    puppeteer.launch.mockResolvedValue(createMockBrowser(oneTestPage()));

    await runTests();

    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    const header = logs.findIndex((l) => l.startsWith('CPU throttling: 6x'));
    const navigating = logs.findIndex((l) => l.startsWith('Navigating to'));
    expect(header).toBeGreaterThanOrEqual(0);
    expect(header).toBeLessThan(navigating);
  });

  it("states the throttle in the run-complete block", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6 });
    puppeteer.launch.mockResolvedValue(createMockBrowser(oneTestPage()));

    await runTests();

    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    const block = logs.find((l) => l.startsWith('--- Run complete ---'));
    expect(block).toContain('  CPU throttle: 6x');
  });

  it("states the throttle in the partial block of an interrupted run", async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, cpuThrottle: 6, chunkSize: 1 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = oneTestPage({
      handlers: [
        { id: 't1', name: 't1', type: 'test' },
        { id: 't2', name: 't2', type: 'test' },
      ],
    });
    page.evaluate = vi.fn()
      .mockResolvedValueOnce([
        { id: 't1', name: 't1', type: 'test' },
        { id: 't2', name: 't2', type: 'test' },
      ])
      .mockResolvedValueOnce([{ id: 't1', status: 'pass' }])
      .mockRejectedValueOnce(new Error('Runtime.callFunctionOn timed out.'));
    puppeteer.launch.mockResolvedValue(createMockBrowser(page));

    await expect(runTests()).rejects.toThrow('timed out');

    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    const block = logs.find((l) => l.startsWith('--- Run complete ---'));
    expect(block).toContain('  CPU throttle: 6x');
    errorSpy.mockRestore();
  });

  it("prints nothing about throttling at full speed", async () => {
    puppeteer.launch.mockResolvedValue(createMockBrowser(oneTestPage()));

    await runTests();

    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => /CPU throttl/.test(l))).toBe(false);
  });
});

describe('runTests --repeat', () => {
  let logSpy;

  function writtenReport() {
    const call = vi.mocked(fs.writeFileSync).mock.calls
      .find(([file]) => String(file).endsWith('run.json'));
    return call ? JSON.parse(call[1]) : null;
  }

  function completeBlock() {
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    return logs.find((l) => l.startsWith('--- Run complete ---'));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    vi.mocked(fs.writeFileSync).mockReset();
    // An earlier test installs an rmSync that throws EPERM. clearAllMocks does
    // not drop that implementation, and a leaked throw becomes a clean warning
    // on every later run.
    vi.mocked(fs.rmSync).mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reloads between rounds, forces a single attempt, and fails the run when any round failed', async () => {
    const rounds = [
      {
        handlers: [
          { id: 's1', name: 'Checkout', type: 'suite' },
          { id: 'a', name: 'checkout flow', parent: 's1', type: 'test' },
          { id: 'b', name: 'receipt', parent: 's1', type: 'test' },
        ],
        status: [
          { id: 'a', status: 'pass' },
          { id: 'b', status: 'pass' },
        ],
      },
      {
        handlers: [
          { id: 's2', name: 'Checkout', type: 'suite' },
          { id: 'c', name: 'checkout flow', parent: 's2', type: 'test' },
          { id: 'd', name: 'receipt', parent: 's2', type: 'test' },
        ],
        status: [
          { id: 'c', status: 'fail', error: 'total mismatch' },
          { id: 'd', status: 'pass' },
        ],
      },
    ];
    let enumerated = 0;
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, retryCount, ids) => {
      if (ids === undefined) {
        const round = rounds[enumerated];
        enumerated += 1;
        return round.handlers;
      }
      expect(retryCount).toBe(1);
      return rounds[enumerated - 1].status;
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, retryCount: 3, coverage: true,
    });

    const failed = await runTests({ repeat: 2 });

    expect(failed).toBe(true);
    expect(page.goto).toHaveBeenCalledTimes(2);
    expect(page.waitForSelector).toHaveBeenCalledTimes(2);
    expect(puppeteer.launch).toHaveBeenCalledTimes(1);
    const block = completeBlock();
    expect(block).toContain('Passed: 1 | Failed: 1 | Skipped: 0');
    expect(block).toContain('Repeat: 2x');
    expect(block).toContain('Flaky (1):');
    expect(block).toContain('~ Checkout > checkout flow (1/2 passed)');
    expect(block).toContain('total mismatch');
    expect(block).not.toContain('Retried');
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes('retries are off'))).toBe(true);
    expect(logs.some((l) => l.includes('Skipping coverage collection (--repeat)'))).toBe(true);

    const report = writtenReport();
    expect(report.run.repeat).toBe(2);
    expect(report.outcome).toBe('failed');
    expect(report.tests.find((t) => t.passes === 1)).toMatchObject({
      status: 'fail', runs: 2, passes: 1,
    });
    const files = vi.mocked(fs.writeFileSync).mock.calls.map(([f]) => String(f));
    expect(files.some((f) => f.includes('.nyc_output'))).toBe(false);
  });

  it('counts every reload as app-ready time', async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const page = createMockPage();
    page.goto = vi.fn(async () => { now += 2_000; });
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) return [{ id: 't', name: 'stable', type: 'test' }];
      now += 500;
      return [{ id: 't', status: 'pass' }];
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ repeat: 3 });
    clock.mockRestore();

    expect(completeBlock()).toContain('  Duration: 7.5s\n  App ready: 6.0s | Tests: 1.5s');
    expect(writtenReport().run.appReadyMs).toBe(6_000);
  });

  describe('warm-up', () => {
    const handlers = [{ id: 't', name: 'stable', type: 'test' }];
    const lazyEntries = (entries) => ({ ok: true, json: async () => ({ entries }) });

    // Tells the three kinds of page.evaluate apart by their arguments: an
    // import of a lazy entry, the enumeration of tests, and a chunk run.
    function createWarmupPage({ onImport = () => {} } = {}) {
      const page = createMockPage();
      const imported = [];
      page.evaluate = vi.fn(async (_fn, first, ids) => {
        if (typeof first === 'string') {
          imported.push(first);
          await onImport(first);
          return null;
        }
        if (ids === undefined) return handlers;
        return [{ id: 't', status: 'pass' }];
      });
      vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
      return { page, imported };
    }

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('does not ask for lazy entries unless warmup is on', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      const { page, imported } = createWarmupPage();

      await runTests();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(imported).toEqual([]);
      expect(page.goto).toHaveBeenCalledTimes(1);
      expect(completeBlock()).not.toContain('Warm-up');
      expect(writtenReport().run).not.toHaveProperty('warmupMs');
    });

    it('loads every lazy entry before the tests, then reloads so the run starts from a clean page', async () => {
      vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, warmup: true });
      const responses = [['/src/pages/orders.tsx'], ['/src/pages/orders.tsx', '/src/tabs/notes.tsx']];
      vi.stubGlobal('fetch', vi.fn(async () => lazyEntries(responses.shift() ?? ['/src/pages/orders.tsx', '/src/tabs/notes.tsx'])));
      const { page, imported } = createWarmupPage();

      await runTests();

      expect(fetch).toHaveBeenCalledWith('http://localhost:5173/__twd/lazy-entries');
      expect(imported).toEqual(['/src/pages/orders.tsx', '/src/tabs/notes.tsx']);
      expect(page.goto).toHaveBeenCalledTimes(2);
      expect(page.waitForSelector).toHaveBeenCalledTimes(2);
      // The imports come before the tests are enumerated.
      const firstEnumeration = page.evaluate.mock.calls.findIndex(([, first]) => first === undefined);
      const lastImport = page.evaluate.mock.calls.findLastIndex(([, first]) => typeof first === 'string');
      expect(lastImport).toBeLessThan(firstEnumeration);
      const logs = logSpy.mock.calls.map((c) => String(c[0]));
      expect(logs.some((l) => l.includes('Warm-up: 2 lazy entries in 2 rounds'))).toBe(true);
    });

    it('reports the warm-up as its own time, apart from app ready and tests', async () => {
      vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, warmup: true });
      let now = 1_000_000;
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      let listed = false;
      vi.stubGlobal('fetch', vi.fn(async () => {
        listed = true;
        return lazyEntries(['/src/pages/orders.tsx']);
      }));
      const { page } = createWarmupPage({ onImport: () => { now += 3_000; } });
      // The first load is cold; the reload after the warm-up is not.
      page.goto = vi.fn(async () => { now += listed ? 500 : 2_000; });
      const chunk = page.evaluate;
      page.evaluate = vi.fn(async (fn, first, ids) => {
        if (ids !== undefined) now += 1_000;
        return chunk(fn, first, ids);
      });

      await runTests();
      clock.mockRestore();

      expect(completeBlock()).toContain('  Duration: 6.5s\n  App ready: 2.0s | Warm-up: 3.5s | Tests: 1.0s');
      const { run } = writtenReport();
      expect(run).toMatchObject({ appReadyMs: 2_000, warmupMs: 3_500, testsMs: 1_000 });
    });

    it('runs without a warm-up, and says why, when the dev server lists no lazy entries', async () => {
      vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, warmup: true });
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => { throw new SyntaxError('<'); } })));
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { page, imported } = createWarmupPage();

      const hasFailures = await runTests();

      expect(hasFailures).toBe(false);
      expect(imported).toEqual([]);
      expect(page.goto).toHaveBeenCalledTimes(1);
      const warnings = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(warnings.some((w) => w.includes('Warm-up skipped') && w.includes('twd-js 1.15.0 or newer'))).toBe(true);
      expect(writtenReport().run).not.toHaveProperty('warmupMs');
      warnSpy.mockRestore();
    });

    it('does not reload when the app has nothing lazy', async () => {
      vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, warmup: true });
      vi.stubGlobal('fetch', vi.fn(async () => lazyEntries([])));
      const { page } = createWarmupPage();

      await runTests();

      expect(page.goto).toHaveBeenCalledTimes(1);
      const logs = logSpy.mock.calls.map((c) => String(c[0]));
      expect(logs.some((l) => l.includes('Warm-up: no lazy entries'))).toBe(true);
    });

    it('names the entries it could not load and still runs the tests', async () => {
      vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, warmup: true });
      const entries = ['/src/pages/orders.tsx', '/src/pages/broken.tsx'];
      vi.stubGlobal('fetch', vi.fn(async () => lazyEntries(entries)));
      const { imported } = createWarmupPage({
        onImport: (entry) => {
          if (entry.includes('broken')) throw new Error('boom\n    at somewhere');
        },
      });

      const hasFailures = await runTests();

      expect(hasFailures).toBe(false);
      expect(imported).toEqual(entries);
      const logs = logSpy.mock.calls.map((c) => String(c[0]));
      expect(logs.some((l) => l.includes('could not load /src/pages/broken.tsx: boom'))).toBe(true);
    });
  });

  it('exits 0 when every round passed', async () => {
    const handlers = [{ id: 't', name: 'stable', type: 'test' }];
    let enumerated = 0;
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) {
        enumerated += 1;
        return handlers;
      }
      return [{ id: 't', status: 'pass' }];
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, navigationTimeout: 45000 });

    const failed = await runTests({ repeat: 3 });

    expect(failed).toBe(false);
    expect(page.goto).toHaveBeenCalledTimes(3);
    // Reloads get the same limit as the first load.
    expect(page.goto).toHaveBeenLastCalledWith('http://localhost:5173', { timeout: 45000 });
    expect(enumerated).toBe(3);
    expect(completeBlock()).toContain('Passed: 1 | Failed: 0 | Skipped: 0');
    expect(completeBlock()).not.toContain('Flaky');
    expect(writtenReport().outcome).toBe('passed');
    expect(writtenReport().run.repeat).toBe(3);
  });

  it('does not bail when the same test fails every round under the default failure limit', async () => {
    const handlers = [{ id: 't', name: 'flaky', type: 'test' }];
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) return handlers;
      return [{ id: 't', status: 'fail', error: 'x' }];
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, maxFailures: 2 });

    const failed = await runTests({ repeat: 4 });

    expect(failed).toBe(true);
    expect(page.goto).toHaveBeenCalledTimes(4);
    const chunks = page.evaluate.mock.calls.filter((call) => call.length === 3);
    expect(chunks).toHaveLength(4);
    expect(completeBlock()).toContain('(0/4 passed)');
    expect(completeBlock()).not.toContain('Flaky');
    expect(completeBlock()).not.toContain('Stopped early');
  });

  it('stops once enough distinct tests have failed, and does not start another round', async () => {
    const handlers = [
      { id: 't1', name: 'one', type: 'test' },
      { id: 't2', name: 'two', type: 'test' },
      { id: 't3', name: 'three', type: 'test' },
    ];
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) return handlers;
      return ids.map((id) => ({ id, status: 'fail', error: 'x' }));
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, maxFailures: 1, chunkSize: 1 });

    await runTests({ repeat: 3 });

    expect(page.goto).toHaveBeenCalledTimes(1);
    const chunks = page.evaluate.mock.calls.filter((call) => call.length === 3);
    expect(chunks).toHaveLength(1);
    expect(chunks[0][2]).toEqual(['t1']);
    expect(completeBlock()).toContain('Stopped early');
    expect(writtenReport().run.repeat).toBe(3);
    expect(writtenReport().tests).toEqual([
      expect.objectContaining({ runs: 1, passes: 0, status: 'fail' }),
    ]);
  });

  it('refuses --repeat together with --shard before launching a browser', async () => {
    await expect(runTests({ repeat: 2, shard: { index: 1, total: 2 } }))
      .rejects.toThrow(/--repeat cannot be combined with --shard/);
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it('refuses --repeat together with recording before launching a browser', async () => {
    await expect(runTests({ repeat: 2, recordOverrides: { enabled: true } }))
      .rejects.toThrow(/--repeat cannot be combined with --record/);
    expect(puppeteer.launch).not.toHaveBeenCalled();
    expect(assertFfmpegCapable).not.toHaveBeenCalled();
  });

  it('refuses --repeat when recording is enabled in the config', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, record: { enabled: true },
    });
    await expect(runTests({ repeat: 2 })).rejects.toThrow(
      /--repeat cannot run with "record\.enabled": true in twd\.config\.json\./,
    );
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it('does not clean the report folder when the config recording refusal throws', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, record: { enabled: true },
    });
    // cleanReportDir would remove these if it ran; a refused run must not.
    vi.mocked(fs.readdirSync).mockReturnValue(['run.json']);

    await expect(runTests({ repeat: 2 })).rejects.toThrow(/record\.enabled/);

    expect(fs.rmSync).not.toHaveBeenCalled();
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it('disables layout snapshots while repeating', async () => {
    const handlers = [{ id: 't', name: 'stable', type: 'test' }];
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) return handlers;
      return [{ id: 't', status: 'pass' }];
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ repeat: 2, updateSnapshots: true, ci: true });

    const [inject, flags] = page.evaluateOnNewDocument.mock.calls[0];
    expect(flags).toEqual({ update: false, ci: false, snapshots: false });
    expect(runInjected(inject, flags)).toEqual({ __TWD_SNAPSHOTS__: false });
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes('Skipping layout snapshots (--repeat)'))).toBe(true);
  });

  it('skips contract validation while repeating', async () => {
    const handlers = [{ id: 't', name: 'stable', type: 'test' }];
    const page = createMockPage();
    page.evaluate = vi.fn(async (_fn, _retryCount, ids) => {
      if (ids === undefined) return handlers;
      return [{ id: 't', status: 'pass' }];
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig, contracts: [{ source: 'api.json' }],
    });
    vi.mocked(loadContracts).mockResolvedValue([]);
    vi.mocked(validateMocks).mockReturnValue({ results: [], skipped: [] });

    await runTests({ repeat: 2 });

    expect(loadContracts).not.toHaveBeenCalled();
    expect(validateMocks).not.toHaveBeenCalled();
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    expect(logs.some((l) => l.includes('Skipping contract validation (--repeat)'))).toBe(true);
  });
});

describe('runTests across viewports', () => {
  const VIEWPORTS = { mobile: { maxWidth: 767 }, desktop: { minWidth: 1024 } };

  // A page that behaves like twd-js with viewports: the handler listing comes
  // back with each test's scope, and a chunk only runs the ids that match the
  // current width, silently dropping the rest, as runByIds does.
  function viewportPage({ handlers, tags, viewports = VIEWPORTS, fail = [] }) {
    const page = createMockPage();
    let width = defaultMockConfig.viewport.width;
    page.setViewport = vi.fn(async (size) => {
      width = size.width;
    });
    const matches = (name, w) => {
      const { minWidth, maxWidth } = viewports[name];
      return (minWidth === undefined || w >= minWidth) && (maxWidth === undefined || w <= maxWidth);
    };
    const testIds = handlers.filter((h) => h.type === 'test').map((h) => h.id);
    // Untagged tests are in every scope; tags naming no declared viewport in none.
    const inViewport = (id, name) => !tags[id] || tags[id].includes(name);
    const scopeAt = (w) =>
      testIds.filter((id) => !tags[id] || tags[id].some((n) => viewports[n] && matches(n, w)));
    page.evaluate = vi.fn(async (fn, retryCount, ids) => {
      if (fn.name === 'readRegisteredHandlers') {
        const named = {};
        for (const name of Object.keys(viewports)) named[name] = testIds.filter((id) => inViewport(id, name));
        return { handlers, viewports: { definitions: viewports, current: scopeAt(width), named } };
      }
      if (fn.name === 'readCurrentScope') return scopeAt(width);
      if (Array.isArray(ids)) {
        const scope = new Set(scopeAt(width));
        return ids
          .filter((id) => scope.has(id))
          .map((id) => (fail.includes(id) ? { id, status: 'fail', error: 'boom' } : { id, status: 'pass' }));
      }
      return undefined;
    });
    return page;
  }

  const handlers = [
    { id: 's', name: 'Header', type: 'suite' },
    { id: 'plain', name: 'plain', parent: 's', type: 'test' },
    { id: 'nav', name: 'nav', parent: 's', type: 'test' },
    { id: 'burger', name: 'burger', parent: 's', type: 'test' },
  ];
  const tags = { nav: ['desktop'], burger: ['mobile'] };

  const runJson = () => {
    const call = vi.mocked(fs.writeFileSync).mock.calls.find(([file]) => String(file).endsWith('run.json'));
    return call ? JSON.parse(call[1]) : null;
  };
  const chunkCalls = (page) => page.evaluate.mock.calls.filter(([, , ids]) => Array.isArray(ids)).map(([, , ids]) => ids);

  let logSpy;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const logs = () => logSpy.mock.calls.map((c) => String(c[0])).join('\n');

  it('runs each test once: the configured size first, then each other viewport', async () => {
    const page = viewportPage({ handlers, tags });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    const failed = await runTests();

    expect(failed).toBe(false);
    expect(chunkCalls(page)).toEqual([['plain', 'nav'], ['burger']]);
    expect(page.setViewport).toHaveBeenLastCalledWith({ width: 767, height: 800 });
    expect(logs()).toContain('Running 3 test(s) across 2 viewport(s)');
    expect(logs()).toContain('desktop 1280x800: 2 test(s)');
    expect(logs()).toContain('mobile 767x800: 1 test(s)');
    expect(logs()).toContain('Passed: 3 | Failed: 0 | Skipped: 0');

    const report = runJson();
    expect(report.tests.map((t) => [t.id, t.viewport])).toEqual([
      ['plain', 'desktop'],
      ['nav', 'desktop'],
      ['burger', 'mobile'],
    ]);
    expect(report.run.viewports).toEqual([
      { name: 'desktop', width: 1280, height: 800, tests: 2 },
      { name: 'mobile', width: 767, height: 800, tests: 1 },
    ]);
    expect(report.shards[0].notRun).toBe(0);
  });

  it('uses viewportSizes from twd.config.json for the other passes', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      viewportSizes: { mobile: { width: 390, height: 844 } },
    });
    const page = viewportPage({ handlers, tags });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.setViewport).toHaveBeenLastCalledWith({ width: 390, height: 844 });
    expect(logs()).toContain('mobile 390x844: 1 test(s)');
  });

  it('stops before a pass whose size the app does not see as that viewport', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      viewportSizes: { mobile: { width: 1000 } },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = viewportPage({ handlers, tags });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await expect(runTests()).rejects.toThrow('does not match the app');

    expect(chunkCalls(page)).toEqual([['plain', 'nav']]);
    expect(runJson().error.message).toContain(
      'Viewport "mobile" at 1000x800 does not match the app\'s definition (max 767px)'
    );
  });

  it('reports tests for undeclared viewports as skipped, with a warning, without failing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const page = viewportPage({
      handlers: [...handlers, { id: 'typo', name: 'typo', parent: 's', type: 'test' }],
      tags: { ...tags, typo: ['deskop'] },
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    const failed = await runTests();

    expect(failed).toBe(false);
    const warnings = warnSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(warnings).toContain('1 test(s) match no declared viewport');
    expect(warnings).toContain('Header > typo');
    expect(runJson().tests.find((t) => t.id === 'typo')).toMatchObject({ status: 'skip', skipReason: 'viewport' });
    expect(logs()).toContain('Passed: 3 | Failed: 0 | Skipped: 1');
    expect(runJson().shards[0].notRun).toBe(0);
  });

  it('records only the first pass and reports the other viewports as skipped', async () => {
    vi.mocked(loadConfig).mockReturnValue({
      ...defaultMockConfig,
      record: {
        enabled: true, dir: './twd-artifacts', filename: null, maxClips: 20, format: 'mp4',
        viewport: { width: 1280, height: 720, deviceScaleFactor: 1 }, fps: 30, speed: 1,
        hideSidebar: true, ffmpegPath: 'ffmpeg',
      },
    });
    const page = viewportPage({ handlers, tags });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();

    // A recording of a few tests makes one clip per test, so one chunk each.
    expect(chunkCalls(page).flat()).toEqual(['plain', 'nav']);
    expect(page.setViewport).toHaveBeenCalledTimes(1);
    expect(logs()).toContain('Recording runs at one size: 1 test(s) for mobile are skipped.');
    expect(runJson().tests.find((t) => t.id === 'burger')).toMatchObject({ status: 'skip', skipReason: 'viewport' });
  });

  it('leaves the other viewports out of a --repeat run, and says so', async () => {
    const page = viewportPage({ handlers, tags });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ repeat: 2 });

    expect(chunkCalls(page).every((ids) => !ids.includes('burger'))).toBe(true);
    expect(logs()).toContain('--repeat runs at one size: 1 test(s) for mobile are left out.');
    const report = runJson();
    expect(report.tests.map((t) => t.id).sort()).toEqual(['nav', 'plain']);
    expect(report.shards[0].notRun).toBe(0);
  });

  it('counts maxFailures across passes', async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, maxFailures: 1, chunkSize: 1 });
    const page = viewportPage({ handlers, tags, fail: ['plain'] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    const failed = await runTests();

    expect(failed).toBe(true);
    expect(chunkCalls(page)).toEqual([['plain']]);
    expect(page.setViewport).toHaveBeenCalledTimes(1);
    expect(runJson().shards[0].notRun).toBe(2);
  });

  it('runs exactly as before when the page reports no viewports', async () => {
    const page = createMockPage({
      handlers: [{ id: '1', name: 'a', type: 'test' }],
      testStatus: [{ id: '1', status: 'pass' }],
    });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(page.setViewport).toHaveBeenCalledTimes(1);
    expect(logs()).toContain('Running 1 test(s)...');
    expect(logs()).not.toContain('viewport(s)');
    const report = runJson();
    expect(report.run.viewports).toBeUndefined();
    expect(report.tests[0].viewport).toBeUndefined();
  });
});

describe('runTests --memory', () => {
  let logSpy;
  const MB = 1024 * 1024;
  const handlers = [
    { id: 's1', name: 'Dashboard', type: 'suite' },
    { id: 'a', name: 'loads charts', parent: 's1', type: 'test' },
    { id: 'b', name: 'filters', parent: 's1', type: 'test' },
    { id: 'c', name: 'exports', parent: 's1', type: 'test' },
  ];

  function writtenFile(name) {
    const call = vi.mocked(fs.writeFileSync).mock.calls
      .find(([file]) => String(file).endsWith(name));
    return call ? JSON.parse(call[1]) : null;
  }

  function completeBlock() {
    const logs = logSpy.mock.calls.map((c) => String(c[0]));
    return logs.find((l) => l.startsWith('--- Run complete ---'));
  }

  // Dispatches on the function handed to page.evaluate. Settled heaps come
  // from `settled`, one per call, baseline first.
  function memoryPage({ settled, failOnChunk = null }) {
    const page = createMockPage();
    const cdp = { send: vi.fn().mockResolvedValue({}) };
    page.createCDPSession = vi.fn().mockResolvedValue(cdp);
    let settledCall = 0;
    let chunkCall = 0;
    page.evaluate = vi.fn(async (fn, _retry, ids, sampleHeap) => {
      if (fn.name === 'readRegisteredHandlers') return { handlers, viewports: null };
      if (fn.name === 'readHeap') {
        const bytes = settled[settledCall++];
        return { bytes, at: settledCall * 100 };
      }
      chunkCall++;
      if (failOnChunk === chunkCall) throw new Error('Protocol error: target closed');
      return ids.map((id, i) => ({
        id,
        status: 'pass',
        ...(sampleHeap ? { heap: { start: { bytes: 10 * MB, at: 150 }, end: { bytes: (20 + i) * MB, at: 160 } } } : {}),
      }));
    });
    return { page, cdp };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, chunkSize: 1 });
    vi.mocked(fs.writeFileSync).mockReset();
    vi.mocked(fs.rmSync).mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('measures after a forced GC at the start and after each chunk, and writes memory.json', async () => {
    const { page, cdp } = memoryPage({ settled: [12 * MB, 13 * MB, 13 * MB, 13 * MB] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ memory: true });

    expect(vi.mocked(puppeteer.launch).mock.calls[0][0].args).toContain('--enable-precise-memory-info');
    const gcs = cdp.send.mock.calls.filter(([method]) => method === 'HeapProfiler.collectGarbage');
    expect(gcs).toHaveLength(4);

    const memory = writtenFile('memory.json');
    expect(memory.outcome).toBe('completed');
    expect(memory.verdict).toBe('stable');
    expect(memory.baseline).toBe(12 * MB);
    expect(memory.final).toBe(13 * MB);
    expect(memory.chunks.map((c) => c.tests)).toEqual([
      ['Dashboard > loads charts'], ['Dashboard > filters'], ['Dashboard > exports'],
    ]);
    expect(memory.highestSampled).toEqual({ bytes: 20 * MB, test: 'Dashboard > loads charts', atMs: 60 });
    expect(memory.perTest).toHaveLength(3);

    const run = writtenFile('run.json');
    expect(run.tests.every((t) => !('heap' in t))).toBe(true);
    expect(completeBlock()).toContain('Memory: ✓ stable');
  });

  it('marks the chunk where retained memory starts growing', async () => {
    const { page } = memoryPage({ settled: [12 * MB, 13 * MB, 22 * MB, 35 * MB] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests({ memory: true });

    expect(writtenFile('memory.json').verdict).toBe('growing');
    expect(completeBlock()).toContain('retained memory growing');
    expect(completeBlock()).toMatch(/tests 1-1\s+13\.0 MB {2}<- starts rising here/);
  });

  it('changes nothing in a run without the flag', async () => {
    const { page } = memoryPage({ settled: [] });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));

    await runTests();

    expect(vi.mocked(puppeteer.launch).mock.calls[0][0].args).toEqual([]);
    expect(page.createCDPSession).not.toHaveBeenCalled();
    const chunkCalls = page.evaluate.mock.calls.filter(([fn]) => fn.name !== 'readRegisteredHandlers');
    expect(chunkCalls.every((call) => call.length === 3)).toBe(true);
    expect(writtenFile('memory.json')).toBeNull();
    expect(completeBlock()).not.toContain('Memory');
  });

  it('writes a partial memory.json when the run is interrupted', async () => {
    const { page } = memoryPage({ settled: [12 * MB, 13 * MB], failOnChunk: 2 });
    vi.mocked(puppeteer.launch).mockResolvedValue(createMockBrowser(page));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(runTests({ memory: true })).rejects.toThrow('target closed');

    const memory = writtenFile('memory.json');
    expect(memory.outcome).toBe('interrupted');
    expect(memory.chunks).toHaveLength(1);
  });

  it('refuses record.enabled in the config before cleaning the report folder', async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, record: { enabled: true } });
    vi.mocked(fs.readdirSync).mockReturnValue(['run.json']);

    await expect(runTests({ memory: true })).rejects.toThrow('"record.enabled": true');
    expect(fs.rmSync).not.toHaveBeenCalled();
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it('refuses --repeat from a direct caller', async () => {
    await expect(runTests({ memory: true, repeat: 3 })).rejects.toThrow('--memory cannot be combined with --repeat');
  });
});

describe('runTests with webServer', () => {
  const handlers = [{ id: '1', name: 'test1', type: 'test' }];
  let stop;

  beforeEach(() => {
    vi.clearAllMocks();
    stop = vi.fn().mockResolvedValue(undefined);
    vi.mocked(startWebServer).mockResolvedValue({ started: true, readyMs: 5, stop });
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, webServer: { command: 'npm run dev' } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const launchWith = (testStatus) => {
    const browser = createMockBrowser(createMockPage({ handlers, testStatus }));
    vi.mocked(puppeteer.launch).mockResolvedValue(browser);
    return browser;
  };

  it('starts the server before the browser and stops it after', async () => {
    const browser = launchWith([{ id: '1', status: 'pass' }]);

    expect(await runTests()).toBe(false);

    expect(startWebServer).toHaveBeenCalledWith({
      url: 'http://localhost:5173',
      webServer: { command: 'npm run dev', timeout: 60000 },
    });
    const [started] = vi.mocked(startWebServer).mock.invocationCallOrder;
    expect(started).toBeLessThan(vi.mocked(puppeteer.launch).mock.invocationCallOrder[0]);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop.mock.invocationCallOrder[0]).toBeGreaterThan(browser.close.mock.invocationCallOrder[0]);
  });

  const output = () => console.log.mock.calls.flat().join('\n');
  const savedRun = () => JSON.parse(
    vi.mocked(fs.writeFileSync).mock.calls.find(([file]) => String(file).endsWith('run.json'))[1]
  ).run;

  it('reports how long the server took to start', async () => {
    vi.mocked(startWebServer).mockResolvedValue({ started: true, readyMs: 8_200, stop });
    launchWith([{ id: '1', status: 'pass' }]);
    await runTests();
    expect(output()).toContain('Dev server start: 8.2s (not in Duration)');
    expect(savedRun().webServerMs).toBe(8_200);
  });

  it('reports no start time for a server that was already running', async () => {
    vi.mocked(startWebServer).mockResolvedValue({ started: false, readyMs: 0, stop });
    launchWith([{ id: '1', status: 'pass' }]);
    await runTests();
    expect(output()).not.toContain('Dev server start');
    expect(savedRun()).not.toHaveProperty('webServerMs');
  });

  it('stops the server when a test fails', async () => {
    launchWith([{ id: '1', status: 'fail', error: 'boom' }]);
    expect(await runTests()).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('stops the server when the run crashes', async () => {
    vi.mocked(puppeteer.launch).mockRejectedValue(new Error('no browser'));
    await expect(runTests()).rejects.toThrow('no browser');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('stops the server when no test matches the filter', async () => {
    launchWith([]);
    expect(await runTests({ testFilters: ['nope'] })).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('never launches the browser when the server fails to start', async () => {
    vi.mocked(startWebServer).mockRejectedValue(
      Object.assign(new Error('"npm run dev" exited'), { name: 'WebServerError', reason: 'exit', exitCode: 1, output: ['port in use'] })
    );
    await expect(runTests()).rejects.toThrow('exited');
    expect(puppeteer.launch).not.toHaveBeenCalled();
    expect(console.error.mock.calls.flat().join('\n')).toContain('port in use');
  });

  it('refuses a bad webServer before starting anything', async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig, webServer: 'npm run dev' });
    await expect(runTests()).rejects.toThrow('"webServer" in twd.config.json');
    expect(startWebServer).not.toHaveBeenCalled();
    expect(puppeteer.launch).not.toHaveBeenCalled();
  });

  it('starts nothing when --changed-since finds no tests', async () => {
    vi.mocked(resolveChangedTitles).mockReturnValue({ titles: [] });
    expect(await runTests({ changedSince: 'main' })).toBe(false);
    expect(startWebServer).not.toHaveBeenCalled();
  });

  it('starts nothing without the key', async () => {
    vi.mocked(loadConfig).mockReturnValue({ ...defaultMockConfig });
    launchWith([{ id: '1', status: 'pass' }]);
    await runTests();
    expect(startWebServer).not.toHaveBeenCalled();
  });
});
