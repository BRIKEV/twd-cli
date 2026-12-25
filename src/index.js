import fs from 'fs';
import path from 'path';
import puppeteer from 'puppeteer';
import { loadConfig, resolveReportOptions } from './config.js';
import { loadContracts, validateMocks } from './contracts.js';
import { printContractReport } from './contractReport.js';
import { generateContractMarkdown } from './contractMarkdown.js';
import { buildTestPath } from './buildTestPath.js';
import { formatRunComplete } from './testSummary.js';
import { selectTestIds } from './filterTests.js';
import { resolveChangedTitles } from './changedTests.js';
import { explainError } from './diagnostics.js';
import { orderedTestIds, chunk } from './testOrder.js';
import { resolveRecordFilename } from './recordFilename.js';
import { resolvePerTestRecording } from './perTestRecording.js';
import { selectShardIds } from './shard.js';
import { parseCpuThrottle } from './cpuThrottle.js';
import { recordRound, failedTestCount, tallyToStatus } from './repeat.js';
import { planViewportPasses } from './viewportPlan.js';
import { buildRunReport } from './runReport.js';
import {
  cleanReportDir, copySnapshotCaptures, writeReportFolder,
  DEFAULT_REPORT_DIR, RECORDINGS_DIR, HTML_FILE, RUN_REPORT_FILE, COVERAGE_FILE,
} from './reportFiles.js';
import { clearFailureCaptures, listFailureCaptures } from './snapshotReport.js';
import { cliVersion } from './version.js';
import { lazyEntriesUrl, warmUpLazyEntries } from './warmup.js';
import { parseWebServer, startWebServer } from './webServer.js';
import {
  createMemoryTracker, settledHeap, buildMemoryReport, withPreciseMemoryArg,
} from './memory.js';
import {
  assertFfmpegCapable,
  createFfmpegLog,
  applyRecordingFraming,
  startRecording,
  watchRecorder,
  stopRecording,
  transcodeForPlayback,
  holdOpeningFrame,
  holdFinalFrame,
} from './recorder.js';

/**
 * Size in bytes of the recorded artifact, or null when it cannot be determined.
 *
 * A resolved `stop()` is not evidence of a usable file. Puppeteer's frame
 * pipeline buffers with `bufferCount(2, 1)`, so nothing is written until a
 * second CDP screencast frame arrives, and Chrome only emits frames on a
 * compositor update. A suite that never repaints, or a run with no tests at
 * all, finishes cleanly with a 0-byte file.
 *
 * The null case is unreachable against the real `fs`, where `statSync` either
 * returns a `Stats` or throws. It exists so an auto-mocked `fs` in the test
 * suite neither crashes here nor invents a bogus warning.
 */
function recordedFileSize(absPath) {
  try {
    const stats = fs.statSync(absPath);
    return stats && typeof stats.size === 'number' ? stats.size : null;
  } catch {
    // statSync throws ENOENT when the file was never created at all.
    return 0;
  }
}

// Passed to page.evaluate, so it runs in the page: `window` is the app, not Node.
// Reloading between --repeat rounds mints new test ids, and both loads have to
// read the registry the same way.
//
// Also reads the app's viewports, in the same call so the number of page
// round-trips does not change. `viewports` is null unless the app declares
// some AND twd-js exposes TestRunner#viewportScope: which test belongs to which
// viewport is always twd-js's answer, never recomputed here. The names of the
// functions matter: tests dispatch on them.
function readRegisteredHandlers() {
  const state = window.__TWD_STATE__;
  const handlers = !state || !state.handlers
    ? []
    : Array.from(state.handlers.values()).map((h) => ({
      id: h.id,
      name: h.name,
      parent: h.parent,
      type: h.type,
    }));
  const registry = window.__TWD_VIEWPORTS__;
  const TestRunner = window.__testRunner;
  const names = registry && registry.viewports ? Object.keys(registry.viewports) : [];
  let viewports = null;
  if (
    names.length > 0
    && typeof TestRunner === 'function'
    && typeof TestRunner.prototype.viewportScope === 'function'
  ) {
    const runner = new TestRunner({});
    const current = runner.viewportScope();
    const named = {};
    for (const name of names) named[name] = Array.from(runner.viewportScope({ viewport: name }) || []);
    viewports = { definitions: registry.viewports, current: current ? Array.from(current) : [], named };
  }
  return { handlers, viewports };
}

// After a resize: the ids twd-js would run at the new width.
function readCurrentScope() {
  const scope = new window.__testRunner({}).viewportScope();
  return scope ? Array.from(scope) : [];
}

// A twd-js page always answers with the object above. A bare array is the shape
// this function returned before viewports, kept readable so nothing that
// produced it breaks.
function toRegistry(result) {
  if (Array.isArray(result)) return { handlers: result, viewports: null };
  return { handlers: result?.handlers ?? [], viewports: result?.viewports ?? null };
}

const describeRange = ({ minWidth, maxWidth }) => {
  if (minWidth !== undefined && maxWidth !== undefined) return `${minWidth}-${maxWidth}px`;
  if (minWidth !== undefined) return `min ${minWidth}px`;
  return `max ${maxWidth}px`;
};

const sizeLabel = ({ width, height }) => `${width}x${height}`;

export async function runTests(options = {}) {
  const {
    testFilters = [],
    changedSince = null,
    recordOverrides = {},
    shard = null,
    reportDir = null,
    noReport = false,
    updateSnapshots = false,
    ci = false,
    cpuThrottle = null,
    repeat = null,
    memory = false,
  } = options;
  const repeatCount = repeat ?? 1;
  const repeating = repeatCount > 1;
  const sharded = Boolean(shard);
  let browser;
  let server = null;
  let config;
  let startedAt = null;
  // Time spent loading the app, --repeat reloads included. null until ready.
  let appReadyMs = null;
  // Time spent loading the lazy screens before the tests. null without a warm-up.
  let warmupMs = null;
  // Time the dev server took to answer. null unless twd-cli started it.
  let webServerMs = null;
  let partialStatus = [];
  let partialHandlers = [];
  let recorder = null;
  let recorderHealth = null;
  let stopOutcome = null;
  let ffmpegLog = null;
  let recordingInfo = null;
  let activeClip = null;
  const workingDir = process.cwd();
  let reportOptions = null;
  let allTestIds = [];
  let filteredIds = [];
  let executed = 0;
  let stoppedEarly = false;
  let throttleRate = 1;
  let viewportSummary = null;
  const recordingInfos = [];
  let memoryTracker = null;
  const memoryReport = (outcome) => (memoryTracker ? buildMemoryReport(memoryTracker.snapshot(), { outcome }) : null);

  // Stops the screencast at most once. Must always run before browser.close():
  // if the browser goes first, ffmpeg is orphaned and the file is truncated.
  //
  // Silent by design — the outcome is reported once, by the caller that knows
  // whether the run is otherwise healthy, rather than twice from two paths.
  const stopRecorder = async () => {
    if (!recorder) return;
    const active = recorder;
    const health = recorderHealth;
    recorder = null;
    recorderHealth = null;
    stopOutcome = await stopRecording(active, health ?? {});
  };

  // The only place ffmpeg's own words ever surface. Puppeteer hands its stderr
  // to the debug logger and to nothing else, so before this the sole way to
  // answer "why did the encode fail" was to point record.ffmpegPath at a
  // wrapper script that tees it.
  const reportRecordingFailure = (reason) => {
    console.error(`\nRecording failed: ${reason}.`);
    const lines = ffmpegLog ? ffmpegLog.lines : [];
    if (lines.length > 0) {
      console.error('ffmpeg reported:');
      for (const line of lines) console.error(`  ${line}`);
    } else {
      console.error('ffmpeg wrote nothing before exiting. Re-run with NODE_DEBUG=puppeteer:ffmpeg for its full output.');
    }
  };

  const SINGLE_SHARD = { index: 1, total: 1 };

  // Never throws: a report that cannot be written must not change the run's outcome.
  const emitReport = (fields) => {
    if (!reportOptions || !config) return null;
    const dir = path.resolve(workingDir, reportOptions.dir);
    const toReportPath = (file) => path.relative(dir, path.resolve(workingDir, file)).split(path.sep).join('/');
    try {
      const snapshots = copySnapshotCaptures(listFailureCaptures(path.resolve(workingDir, config.snapshotDir)), dir);
      const report = buildRunReport({
        shard: shard ?? SINGLE_SHARD,
        startedAt: startedAt ?? Date.now(),
        endedAt: Date.now(),
        appReadyMs,
        warmupMs,
        webServerMs,
        allTestIds,
        filteredIds,
        filters: testFilters,
        handlers: partialHandlers,
        tests: partialStatus.map((t) => (t.recording ? { ...t, recording: toReportPath(t.recording) } : t)),
        executed,
        notRun: 0,
        stoppedEarly,
        retryCount: repeating ? 1 : config.retryCount,
        repeat: repeating ? repeatCount : null,
        viewports: viewportSummary,
        version: cliVersion(),
        url: config.url,
        snapshots,
        ...fields,
        recording: fields.recording ? { ...fields.recording, file: toReportPath(fields.recording.file) } : null,
        recordings: recordingInfos.map((r) => ({ ...r, file: toReportPath(r.file) })),
        coverage: fields.coverage ? { file: sharded ? COVERAGE_FILE : toReportPath(fields.coverage.file) } : null,
      });
      writeReportFolder(dir, report, {
        formats: reportOptions.formats,
        coverage: sharded ? fields.coverageData ?? null : null,
        memory: memoryReport(fields.error ? 'interrupted' : 'completed'),
      });
      return path.join(reportOptions.dir, reportOptions.formats.includes('html') ? HTML_FILE : RUN_REPORT_FILE)
        .split(path.sep).join('/').replace(/^\.\//, '');
    } catch (err) {
      console.warn(`Warning: could not write the run report: ${err.message}`);
      return null;
    }
  };

  try {
    config = loadConfig();
    // Cleared here, before anything else can crash the run (the ffmpeg probe,
    // loadContracts, puppeteer.launch, a bad --changed-since ref): nothing
    // writes a capture before navigation, so a PASSED zero-test report can
    // never show a stale ".failed.png" from an earlier run.
    clearFailureCaptures(path.resolve(workingDir, config.snapshotDir));
    // A sharded run always writes its report: merge needs every shard's
    // artifact to explain a gap, so --no-report / "report": false are ignored
    // (with a warning) rather than silently leaving a hole merge cannot diagnose.
    const shardIgnoredNoReport = sharded && noReport;
    const shardIgnoredReportFalse = sharded && config.report === false;
    reportOptions = resolveReportOptions(
      shardIgnoredReportFalse ? undefined : config.report,
      { noReport: sharded ? false : noReport, reportDir }
    );
    if (shardIgnoredNoReport || shardIgnoredReportFalse) {
      console.warn('Warning: --shard always writes a report; ignoring --no-report / "report": false.');
    }
    if (reportOptions?.unknownFormats.length) {
      console.warn(`Warning: unknown report format(s) ignored: ${reportOptions.unknownFormats.join(', ')}`);
    }
    // config.record can be a shared default object; copy instead of mutating it.
    // Resolved before cleanReportDir: a refused --repeat run must not delete
    // the previous report. Flag combinations are refused in parseRunArgs;
    // this guards direct runTests callers and the config-only case.
    const record = { ...(config.record || {}), ...recordOverrides };
    const recording = Boolean(record.enabled);
    if (!record.dir) record.dir = path.join(reportOptions?.dir ?? DEFAULT_REPORT_DIR, RECORDINGS_DIR);
    if (repeating) {
      const flagConflict = [
        sharded ? '--shard' : null,
        recordOverrides?.enabled ? '--record' : null,
      ].filter(Boolean);
      if (flagConflict.length) {
        const error = new Error(`twd-cli run: --repeat cannot be combined with ${flagConflict.join(' and ')}.`);
        error.usage = true;
        throw error;
      }
      if (config.record?.enabled) {
        const error = new Error('twd-cli run: --repeat cannot run with "record.enabled": true in twd.config.json.');
        error.usage = true;
        throw error;
      }
    }

    if (memory) {
      const flagConflict = [
        repeating ? '--repeat' : null,
        recordOverrides?.enabled ? '--record' : null,
      ].filter(Boolean);
      if (flagConflict.length) {
        const error = new Error(`twd-cli run: --memory cannot be combined with ${flagConflict.join(' and ')}.`);
        error.usage = true;
        throw error;
      }
      if (config.record?.enabled) {
        const error = new Error('twd-cli run: --memory cannot run with "record.enabled": true in twd.config.json.');
        error.usage = true;
        throw error;
      }
    }

    if (reportOptions) {
      try {
        cleanReportDir(path.resolve(workingDir, reportOptions.dir));
      } catch (err) {
        // A report that cannot be cleaned must not fail the run: same rule as
        // a report that cannot be written.
        console.warn(`Warning: could not clean the report folder: ${err.message}`);
      }
    }
    if (config.contractReportPath) {
      console.warn('Warning: contractReportPath is deprecated and will be removed; the report folder\'s summary.md carries contract results.');
    }

    // Before anything launches, and before --changed-since can return early.
    // The config value is checked even when the flag overrides it: otherwise a
    // bad one only fails the runs nobody passes a flag to, which is CI.
    const configThrottle = parseCpuThrottle(config.cpuThrottle ?? 1, '"cpuThrottle" in twd.config.json');
    throttleRate = cpuThrottle ?? configThrottle;
    const webServer = parseWebServer(config.webServer);

    // Resolved before anything else, including the ffmpeg probe: a branch that
    // changed no tests then needs neither a browser, nor a dev server, nor
    // ffmpeg. That is the step this deletes from every caller's workflow, which
    // otherwise counts the titles itself and skips the job.
    let changedTitles = null;
    if (changedSince) {
      changedTitles = resolveChangedTitles(changedSince, workingDir).titles;
      if (changedTitles.length === 0) {
        // A query with an empty result is not a failure, unlike a --test filter
        // that matched nothing.
        console.log(`No tests changed since ${changedSince} — nothing to run.`);
        emitReport({});
        return false;
      }
      console.log(
        `Changed since ${changedSince}: ${changedTitles.length} test title(s) to match.`
      );
    }
    if (recording) {
      assertFfmpegCapable(record.ffmpegPath, record.format);
      ffmpegLog = createFfmpegLog();
    }

    // Load contract validators if configured. --repeat skips them: a contract
    // checked across n reloads is a different question, and out of scope here.
    let contractValidators = [];
    const contractsConfigured = Boolean(config.contracts && config.contracts.length > 0);
    if (repeating) {
      console.log('Skipping layout snapshots (--repeat).');
    }
    if (repeating && contractsConfigured) {
      console.log('Skipping contract validation (--repeat).');
    } else if (contractsConfigured) {
      contractValidators = await loadContracts(config.contracts, workingDir);
    }

    // Before the browser: a server that cannot start needs no Chrome, and its
    // signal handlers have to run ahead of puppeteer's, which exit at once.
    if (webServer) {
      server = await startWebServer({ url: config.url, webServer });
      if (server.started) webServerMs = server.readyMs;
    }

    browser = await puppeteer.launch({
      headless: config.headless,
      args: memory ? withPreciseMemoryArg(config.puppeteerArgs) : config.puppeteerArgs,
      protocolTimeout: config.protocolTimeout,
      // Only while recording, and it delegates every other channel, so a run
      // that is not recording keeps puppeteer's own debug logger untouched.
      ...(ffmpegLog ? { logger: ffmpegLog.logger } : {}),
    });

    const page = await browser.newPage();

    // Before the navigation, so the app boots throttled as well: a race is as
    // likely in the first render as anywhere in a test.
    if (throttleRate > 1) {
      await page.emulateCPUThrottling(throttleRate);
      console.log(
        `CPU throttling: ${throttleRate}x (the browser runs ${throttleRate} times slower; the dev server does not).`
      );
    }

    // Every run gets an explicit viewport, not just a recorded one. Layout
    // snapshots are only reproducible if the size is fixed and stated: relying
    // on puppeteer's implicit default would mean an upgrade could change it and
    // invalidate every committed reference at once, without a word.
    // record.viewport still wins while recording, since it sets the video size.
    await page.setViewport(recording ? record.viewport : config.viewport);

    // Register mock collector for contract validation
    const collectedMocks = new Map();
    const occurrenceCounters = new Map();
    if (!repeating && config.contracts && config.contracts.length > 0) {
      await page.exposeFunction('__twdCollectMock', (mock) => {
        const occKey = `${mock.alias}:${mock.testId}`;
        const count = (occurrenceCounters.get(occKey) || 0) + 1;
        occurrenceCounters.set(occKey, count);

        const dedupKey = `${mock.method}:${mock.url}:${mock.status}:${mock.testId}:${count}`;
        collectedMocks.set(dedupKey, { ...mock, occurrence: count });
      });
    }

    // evaluateOnNewDocument, never evaluate: this runs before any script on the
    // page, so the flags are already set by the time matchLayout reads them.
    // The twdSnapshot vite plugin sets its own flag with ??= precisely so this
    // injection wins. __TWD_SNAPSHOTS__ is on here (off under --repeat)
    // because twd-cli is where a layout snapshot is actually decided.
    await page.evaluateOnNewDocument((flags) => {
      // Explicit false under --repeat: twd-js defaults this with ??= true,
      // so leaving it unset would turn snapshots back on.
      window.__TWD_SNAPSHOTS__ = flags.snapshots ?? true;
      if (flags.update) window.__TWD_UPDATE_SNAPSHOTS__ = true;
      if (flags.ci) window.__TWD_SNAPSHOT_CI__ = true;
    }, { update: repeating ? false : updateSnapshots, ci: repeating ? false : ci, snapshots: !repeating });

    // Navigate to your development server
    startedAt = Date.now();
    console.log(`Navigating to ${config.url} ...`);
    await page.goto(config.url, { timeout: config.navigationTimeout });

    // Wait for the selector to be available
    await page.waitForSelector('#twd-sidebar-root', { timeout: config.timeout });
    appReadyMs = Date.now() - startedAt;

    if (config.warmup) {
      const warmupStartedAt = Date.now();
      console.log('Warming up the lazy screens ...');
      const warmup = await warmUpLazyEntries({ page, url: config.url });
      if (!warmup.available) {
        console.warn(
          `Warm-up skipped: ${lazyEntriesUrl(config.url)} did not return a list of lazy entries. ` +
          'It needs the twd() Vite plugin from twd-js 1.15.0 or newer.'
        );
      } else if (warmup.entries === 0) {
        console.log('Warm-up: no lazy entries to load.');
        warmupMs = Date.now() - warmupStartedAt;
      } else {
        // Reload, so the tests start from the page they would have had without
        // a warm-up: no module already evaluated, and coverage counters at
        // zero. Only the server keeps what it compiled.
        await page.goto(config.url, { timeout: config.navigationTimeout });
        await page.waitForSelector('#twd-sidebar-root', { timeout: config.timeout });
        warmupMs = Date.now() - warmupStartedAt;
        const roundWord = warmup.rounds === 1 ? 'round' : 'rounds';
        console.log(
          `Warm-up: ${warmup.entries} lazy entries in ${warmup.rounds} ${roundWord} ` +
          `(${(warmupMs / 1000).toFixed(1)}s)`
        );
        for (const { entry, message } of warmup.failed.slice(0, 5)) {
          console.log(`  could not load ${entry}: ${message}`);
        }
        if (warmup.failed.length > 5) console.log(`  ... and ${warmup.failed.length - 5} more`);
      }
    }

    if (recording) {
      await applyRecordingFraming(page, record);
    }

    // Enumerate registered handlers (for the count line and --test filtering)
    const registry = toRegistry(await page.evaluate(readRegisteredHandlers));
    const registeredHandlers = registry.handlers;
    partialHandlers = registeredHandlers;
    // One pass per viewport, unless --repeat or recording pins the run to a
    // single size (they still use the plan, to say what they leave out).
    const planned = Boolean(registry.viewports) && !repeating && !recording;

    // The full discovered order, before any filtering. Computed here, ahead of
    // the filter branch below, so a "no tests matched" report emitted from
    // inside that branch still shows the real discovery.totalTests instead of
    // the empty initial value.
    allTestIds = orderedTestIds(registeredHandlers);

    // Resolve filters to a concrete set of test ids (null = run all). Typed
    // --test filters and computed --changed-since titles are one set: filters
    // already OR together, so there is no precedence rule to remember and
    // --test stays usable to add one extra test to a branch's own.
    const activeFilters = changedTitles ? [...testFilters, ...changedTitles] : testFilters;
    let selectedIds = null;
    if (activeFilters.length > 0) {
      const { ids, unmatchedFilters } = selectTestIds(registeredHandlers, activeFilters);

      if (ids.length === 0) {
        if (changedTitles) {
          console.log(
            `No registered test matched the ${changedTitles.length} title(s) changed since ${changedSince}.`
          );
          emitReport({});
          await browser.close();
          return false;
        }
        console.error(
          `No tests matched filter(s): ${testFilters.map((f) => `"${f}"`).join(', ')}`
        );
        emitReport({ error: { message: `No tests matched filter(s): ${testFilters.map((f) => `"${f}"`).join(', ')}`, diagnostic: null } });
        await browser.close();
        return true;
      }

      // Only filters the user actually typed. A computed title that matches no
      // registered test is normal — the file it lives in may not be loaded —
      // and warning about it would be unactionable noise on every run.
      const unmatchedTyped = unmatchedFilters.filter((f) => testFilters.includes(f));
      if (unmatchedTyped.length > 0) {
        console.warn(
          `Warning: these filter(s) matched no tests (others did): ${unmatchedTyped.map((f) => `"${f}"`).join(', ')}`
        );
      }

      selectedIds = ids;
      console.log(`Filtering: running ${ids.length} test(s) matching --test filter(s).`);
    } else {
      const testCount = registeredHandlers.filter((h) => h.type === 'test').length;
      // With viewports the plan below says it, split by size.
      if (!planned) console.log(`Running ${testCount} test(s)...`);
    }

    // Resolve the ordered id list to run: the filter result, or all tests.
    //
    // allTestIds (computed above) is the full ordered list, before filtering or
    // slicing. Its order is what the fingerprint covers (as paths; the ids
    // themselves are random per page load) and its length is
    // discovery.totalTests, so every shard agrees on both regardless of which
    // slice it took. filteredIds is the list the shards divide, so it is what
    // executed + notRun must total.
    filteredIds = selectedIds ?? allTestIds;
    let baseIds = sharded
      ? selectShardIds(filteredIds, shard.index, shard.total)
      : filteredIds;

    if (sharded) {
      console.log(
        `Shard ${shard.index}/${shard.total}: running ${baseIds.length} of ${filteredIds.length} test(s).`
      );
    }

    // Each test runs once, in the first pass that takes it: the tests in scope
    // at the size the page is at now, then one pass per remaining viewport. No
    // reload in between, so ids stay valid and run.json keeps one row per test.
    const currentSize = recording ? record.viewport : config.viewport;
    let passes = [{ name: undefined, size: null, ids: baseIds }];
    const viewportSkipped = [];
    if (registry.viewports) {
      const plan = planViewportPasses({
        selectedIds: baseIds,
        currentScope: registry.viewports.current,
        namedScopes: registry.viewports.named,
        viewports: registry.viewports.definitions,
        base: currentSize,
        overrides: config.viewportSizes ?? {},
      });
      const first = plan.passes.filter((p) => p.size === null);
      const later = plan.passes.filter((p) => p.size !== null);
      const laterCount = later.reduce((n, p) => n + p.ids.length, 0);
      const laterNames = later.map((p) => p.name).join(', ');

      if (plan.unmatched.length > 0) {
        const paths = plan.unmatched.map((id) => buildTestPath(id, registeredHandlers) ?? id);
        console.warn(
          `Warning: ${plan.unmatched.length} test(s) match no declared viewport, so they never run. Check the viewport names:\n  ${paths.join('\n  ')}`
        );
      }

      if (repeating) {
        // --repeat reloads every round and joins rounds by position, so the
        // other viewports are left out rather than reported.
        if (laterCount > 0) {
          console.log(`--repeat runs at one size: ${laterCount} test(s) for ${laterNames} are left out.`);
        }
        baseIds = first.flatMap((p) => p.ids);
        filteredIds = baseIds;
      } else {
        if (recording && laterCount > 0) {
          console.log(`Recording runs at one size: ${laterCount} test(s) for ${laterNames} are skipped.`);
        }
        passes = recording ? first : plan.passes;
        const skippedIds = recording ? [...plan.unmatched, ...later.flatMap((p) => p.ids)] : plan.unmatched;
        for (const id of baseIds) {
          if (skippedIds.includes(id)) viewportSkipped.push({ id, status: 'skip', skipReason: 'viewport' });
        }
        viewportSummary = passes.map((p) => ({
          name: p.name,
          ...(({ width, height }) => ({ width, height }))(p.size ?? currentSize),
          tests: p.ids.length,
        }));
        if (planned) {
          const total = passes.reduce((n, p) => n + p.ids.length, 0);
          console.log(`Running ${total} test(s) across ${passes.length} viewport(s)`);
          for (const p of passes) {
            console.log(`  ${p.name ?? 'no viewport'} ${sizeLabel(p.size ?? currentSize)}: ${p.ids.length} test(s)`);
          }
        }
      }
    }

    const { perTest, reason: perTestReason } = resolvePerTestRecording({
      recording,
      testCount: baseIds.length,
      filename: record.filename,
      maxClips: record.maxClips,
    });
    if (perTestReason) console.log(perTestReason);

    // A chunk is one runByIds call, so a clip per test needs one test per chunk.
    // Chunks never straddle two passes: a pass may need a resize first.
    const chunks = passes.flatMap((pass) =>
      chunk(pass.ids, perTest ? 1 : config.chunkSize).map((ids) => ({ ids, pass }))
    );

    const startClip = async (testNames) => {
      const filename = resolveRecordFilename({
        testNames,
        filename: record.filename,
        format: record.format,
      });
      const output = path.join(record.dir, filename);
      const absolute = path.resolve(workingDir, output);
      recorder = await startRecording(page, record, absolute);
      // Attached immediately: an encoder that rejects puppeteer's arguments dies
      // within a second of the first frame, long before the run is over.
      recorderHealth = watchRecorder(recorder);
      await holdOpeningFrame(record.preRoll);
      return { output, absolute };
    };

    // holdFinalFrame before stopping is what gets the last result into the video
    // at all, not just a pause on the end.
    const finishClip = async (clip, testCount) => {
      await holdFinalFrame(page, record.postRoll);
      await stopRecorder();

      if (stopOutcome && !stopOutcome.ok) {
        // A broken recording is a failed run even when every test passed: the
        // artifact was the point of asking for one, and a silent pass would send
        // the next person looking for a video that is not there.
        reportRecordingFailure(stopOutcome.reason);
        console.error(`The file at ${clip.output} is incomplete.`);
        return { failed: true, info: null };
      }

      if (recordedFileSize(clip.absolute) === 0) {
        // Report what is on disk, not that stop() resolved.
        console.warn(`Warning: recording produced an empty file at ${clip.output}.`);
        console.warn(
          'Chrome only emits video frames when the page repaints, so a run with no visible changes (or no tests) records nothing.'
        );
        return { failed: false, info: null };
      }

      // Only mp4 needs this. webm carrying VP9 is exactly what a .webm is for,
      // and a gif is already universally playable.
      if (record.format === 'mp4') {
        const converted = transcodeForPlayback(record.ffmpegPath, clip.absolute);
        if (!converted.ok) {
          console.warn(`Warning: could not convert the recording to H.264: ${converted.reason}`);
          console.warn(
            'The file is VP9 in an mp4 container, which plays in Chrome or VLC but not in QuickTime or Preview.'
          );
        }
      }

      // Measured after the conversion, which replaces the file and shrinks it
      // by roughly four times.
      const info = { file: clip.output, bytes: recordedFileSize(clip.absolute) };
      console.log(`Recorded ${testCount} test(s) to ${clip.output}`);
      return { failed: false, info };
    };

    // Recording starts here, not earlier: the output path is fixed up front by
    // page.screencast(), and the filename depends on which tests survived the
    // filter. Starting after baseIds is resolved also means the "no tests
    // matched" early return can never leave a recorder running.
    if (recording) {
      if (!perTest) {
        const testNames = baseIds
          .map((id) => buildTestPath(id, registeredHandlers))
          .filter(Boolean);
        activeClip = await startClip(testNames);
      }

      if (record.pace) {
        // twd-js spaces out its own command loop, so frames are captured at
        // full rate rather than the video being stretched afterwards.
        // Returns null when the installed twd-js predates the pacing hook, so
        // an older version degrades to an unpaced recording instead of
        // crashing the run with a bare TypeError.
        const applied = await page.evaluate((ms) => {
          if (typeof window.__twdSetPace !== 'function') return null;
          return window.__twdSetPace(ms);
        }, record.pace);

        if (applied === null) {
          console.warn(
            'Warning: --record-pace needs twd-js 1.9.0 or newer (no pacing hook found). Recording unpaced.'
          );
        } else if (applied !== record.pace) {
          // twd-js clamps, so report what actually took effect.
          console.warn(`Warning: pace clamped to ${applied}ms (requested ${record.pace}ms).`);
        }
      }
    }

    // Handlers for path-building/summary come from the enumeration so partial
    // results are always printable even if a chunk never returns.
    const handlers = registeredHandlers;
    partialStatus = [];
    let recordingFailed = false;
    let recordingAbandoned = false;

    // One in-page callback for every chunk. --repeat passes attemptCount 1:
    // retryCount counts attempts, and a second attempt is the flake this flag
    // exists to see. 0 is not "no retries" — the in-page onFail then reads
    // err.message off null and the chunk throws.
    const runChunk = (ids, attemptCount) => page.evaluate(async (retryCount, chunkIds, sampleHeap) => {
      const TestRunner = window.__testRunner;
      const testStatus = [];
      // --memory only: the heap at each test boundary, no GC.
      const heapAt = new Map();
      const readHeap = () => (performance.memory
        ? { bytes: performance.memory.usedJSHeapSize, at: performance.now() }
        : null);
      const withHeap = (entry, test) => {
        if (sampleHeap) entry.heap = { start: heapAt.get(test.id) ?? null, end: readHeap() };
        return entry;
      };
      // Hooks and every attempt included. Skipped tests never start.
      const startedAt = new Map();
      const elapsed = (test) => (startedAt.has(test.id)
        ? Math.round(performance.now() - startedAt.get(test.id))
        : undefined);
      const runner = new TestRunner({
        onStart: (test) => {
          test.status = "running";
          startedAt.set(test.id, performance.now());
          if (sampleHeap) heapAt.set(test.id, readHeap());
        },
        onPass: (test, retryAttempt) => {
          test.status = "done";
          const entry = { id: test.id, status: "pass", durationMs: elapsed(test) };
          if (retryAttempt !== undefined) entry.retryAttempt = retryAttempt;
          testStatus.push(withHeap(entry, test));
        },
        onFail: (test, err) => {
          test.status = "done";
          // The raw snapshot travels out; src/failureDiagnostics.js renders
          // it in Node. This callback is serialised into the page and has no
          // module scope, so it cannot reach a formatter, and duplicating one
          // here would be a copy that drifts. `undefined` on a twd-js without
          // diagnostics support, and dropped by serialisation.
          testStatus.push(withHeap({
            id: test.id,
            status: "fail",
            durationMs: elapsed(test),
            diagnostics: test.diagnostics,
            error: `${err.message} (at ${window.location.href})`,
          }, test));
        },
        onSkip: (test) => {
          test.status = "done";
          testStatus.push({ id: test.id, status: "skip" });
        },
      }, { retryCount });
      await runner.runByIds(chunkIds);
      return testStatus;
      // The third argument only under --memory, so a default run's call is unchanged.
    }, attemptCount, ids, ...(memory ? [true] : []));

    if (repeating) {
      // Ids are random per page load, so each round reloads, re-enumerates and
      // joins results by registration index rather than by id.
      console.log(`Repeating each test ${repeatCount} times; retries are off for this run.`);
      const tally = new Map();
      let handlersNow = registeredHandlers;
      let orderedNow = allTestIds;
      let selection = baseIds;

      for (let round = 1; round <= repeatCount && !stoppedEarly; round++) {
        if (round > 1) {
          console.log(`Repeat ${round}/${repeatCount}: reloading ${config.url} ...`);
          const reloadStartedAt = Date.now();
          await page.goto(config.url, { timeout: config.navigationTimeout });
          await page.waitForSelector('#twd-sidebar-root', { timeout: config.timeout });
          appReadyMs += Date.now() - reloadStartedAt;
          const registryNow = toRegistry(await page.evaluate(readRegisteredHandlers));
          handlersNow = registryNow.handlers;
          partialHandlers = handlersNow;
          const activeFilters = changedTitles ? [...testFilters, ...changedTitles] : testFilters;
          orderedNow = orderedTestIds(handlersNow);
          allTestIds = orderedNow;
          if (activeFilters.length > 0) {
            const { ids } = selectTestIds(handlersNow, activeFilters);
            if (ids.length === 0) {
              throw new Error(`Repeat ${round}/${repeatCount}: no tests matched after reload.`);
            }
            selection = ids;
            filteredIds = ids;
          } else {
            selection = orderedNow;
            filteredIds = orderedNow;
          }
          // Same rule as round 1: only what runs at this size.
          if (registryNow.viewports) {
            const inScope = new Set(registryNow.viewports.current);
            selection = selection.filter((id) => inScope.has(id));
            filteredIds = selection;
          }
        }

        for (const ids of chunk(selection, config.chunkSize)) {
          const chunkStatus = await runChunk(ids, 1);
          recordRound(tally, orderedNow, chunkStatus, handlersNow);
          partialStatus = tallyToStatus(tally);
          executed = tally.size;
          // Distinct tests, not failed rounds: one test failing every round
          // must not trip the default limit of 10 and cut the measurement short.
          if (config.maxFailures > 0 && failedTestCount(tally) >= config.maxFailures) {
            stoppedEarly = true;
            break;
          }
        }
      }
    } else {
      const seenIds = new Set();
      // Tests no pass takes are settled before anything runs, so a crash
      // mid-run still reports them for what they are.
      partialStatus.push(...viewportSkipped);
      executed += viewportSkipped.length;
      let activePass = null;

      // After the warm-up reload and the enumeration, right before the tests.
      let cdp = null;
      if (memory) {
        cdp = await page.createCDPSession();
        memoryTracker = createMemoryTracker();
        memoryTracker.setBaseline(await settledHeap(page, cdp));
        if (!memoryTracker.available) {
          console.warn('Warning: --memory: this browser has no performance.memory, so nothing will be measured.');
        }
      }

      for (const { ids, pass } of chunks) {
        if (pass !== activePass) {
          activePass = pass;
          if (pass.size) {
            await page.setViewport(pass.size);
            // twd-js decides what matches. A size outside the app's range would
            // otherwise run nothing and look like an empty pass.
            const inScope = new Set(await page.evaluate(readCurrentScope));
            if (!pass.ids.every((id) => inScope.has(id))) {
              const range = describeRange(registry.viewports.definitions[pass.name]);
              throw new Error(
                `Viewport "${pass.name}" at ${sizeLabel(pass.size)} does not match the app's definition (${range}). ` +
                `Set viewportSizes.${pass.name} in twd.config.json to a size inside that range.`
              );
            }
          }
        }

        let chunkClip = null;
        if (perTest && !recordingFailed) {
          const testNames = ids.map((id) => buildTestPath(id, registeredHandlers)).filter(Boolean);
          chunkClip = await startClip(testNames);
        } else if (perTest && !recordingAbandoned) {
          // Every further clip would stop against the same dead encoder, each one
          // racing the 30s deadline, so maxClips stalls replace one. The tests keep
          // running: a broken encoder must not swallow their results.
          recordingAbandoned = true;
          console.error('Recording stopped for the rest of the run. The remaining tests still run, unrecorded.');
        }

        const chunkStatus = await runChunk(ids, config.retryCount);

        const heapSamples = [];
        for (const { heap, ...entry } of chunkStatus) {
          if (heap) heapSamples.push({ test: buildTestPath(entry.id, registeredHandlers) ?? entry.id, ...heap });
          if (seenIds.has(entry.id)) continue;
          seenIds.add(entry.id);
          partialStatus.push(pass.name === undefined ? entry : { ...entry, viewport: pass.name });
        }
        executed += ids.length;

        if (memoryTracker?.available) {
          memoryTracker.addChunk({
            tests: ids.map((id) => buildTestPath(id, registeredHandlers) ?? id),
            heapSamples,
            settled: await settledHeap(page, cdp),
          });
        }

        let bail = false;
        if (config.maxFailures > 0) {
          const failed = partialStatus.filter((t) => t.status === 'fail').length;
          if (failed >= config.maxFailures) {
            stoppedEarly = true;
            bail = true;
          }
        }

        if (perTest && chunkClip) {
          const result = await finishClip(chunkClip, ids.length);
          if (result.failed) recordingFailed = true;
          if (result.info) recordingInfos.push(result.info);
          if (result.info) for (const entry of partialStatus) if (ids.includes(entry.id)) entry.recording = result.info.file;
        }

        if (bail) break;
      }
    }

    if (recording && !perTest) {
      const result = await finishClip(activeClip, executed);
      recordingFailed = result.failed;
      recordingInfo = result.info;
      if (result.info) recordingInfos.push(result.info);
    } else {
      await stopRecorder();
    }

    if (perTest && recordingInfos.length > 0) {
      console.log(`Recorded ${recordingInfos.length} clip(s), one per test.`);
    }

    const testStatus = partialStatus;
    const endedAt = Date.now();
    const durationMs = endedAt - startedAt;
    const notRun = baseIds.length - executed;

    // Exit with appropriate code
    let hasFailures = recordingFailed || stoppedEarly || testStatus.some((test) => test.status === 'fail');

    // Enrich collected mocks with full test path names
    for (const [, mock] of collectedMocks) {
      if (mock.testId) {
        mock.testName = buildTestPath(mock.testId, handlers);
      }
    }

    // Contract validation. A sharded run validates even after an early stop and
    // flags the result partial, so merge can say exactly what is missing rather
    // than silently dropping a shard's worth of mocks. A non-sharded run keeps
    // skipping, exactly as before. --repeat never validates: the skip was logged
    // before launch, and the report must not claim a check that did not happen.
    let contractsBlock = {
      configured: repeating ? false : contractsConfigured,
      partial: false,
      results: [],
      skipped: [],
    };

    if (!repeating && contractsConfigured && (sharded || !stoppedEarly)) {
      // Never under sharding. A shard whose slice exercised no mocks — and any
      // shard with an empty slice — collects nothing, which is normal, so this
      // would advertise a twd-js version problem that does not exist on the
      // happy path of every sharded CI run.
      if (collectedMocks.size === 0 && !sharded) {
        console.log('\nNo mocks collected — ensure twd-js supports contract collection');
      }
      const validationOutput = validateMocks(collectedMocks, contractValidators);
      const hasContractErrors = printContractReport(validationOutput);
      if (hasContractErrors) {
        hasFailures = true;
      }

      contractsBlock = {
        configured: true,
        partial: stoppedEarly,
        results: validationOutput.results,
        skipped: validationOutput.skipped,
      };

      if (stoppedEarly) {
        console.log('\n⚠ Contract data is partial — this shard stopped early.');
      }

      // Write markdown report for CI/PR integration.
      //
      // Only a whole run produces a meaningful markdown report. Under sharding
      // each shard would overwrite the others with a quarter of the picture, so
      // `merge` writes it instead.
      if (config.contractReportPath && !sharded) {
        const reportPath = path.resolve(workingDir, config.contractReportPath);
        const reportDirPath = path.dirname(reportPath);
        if (!fs.existsSync(reportDirPath)) {
          fs.mkdirSync(reportDirPath, { recursive: true });
        }
        const markdown = generateContractMarkdown(validationOutput);
        fs.writeFileSync(reportPath, markdown);
        console.log(`Contract report written to ${config.contractReportPath}`);
      }
    } else if (contractsConfigured && stoppedEarly) {
      console.log('\nSkipping contract validation — run stopped early (partial data).');
    }

    // Handle code coverage if enabled.
    //
    // The filter gate is unchanged: a --test filter still suppresses coverage,
    // because a filtered run's number is a misleading project-wide figure. A
    // shard slice is not a filter.
    //
    // The failure gate is relaxed for sharded runs only. hasFailures is per
    // shard, so applying it here would let three green shards write coverage
    // while a red fourth writes none — a merged report that looks complete but
    // is missing a quarter of the code paths. `merge` applies the gate to the
    // true global result instead.
    if (repeating && config.coverage) {
      console.log('Skipping coverage collection (--repeat).');
    } else if (selectedIds && config.coverage) {
      console.log('Skipping coverage collection (test filter active).');
    }

    let coverageData = null;
    if (config.coverage && !repeating && !selectedIds && (sharded || !hasFailures)) {
      coverageData = await page.evaluate(() => window.__coverage__);
      if (!coverageData) {
        console.log('No code coverage data found.');
      }
    }

    // A sharded run's coverage goes to the report dir and nowhere else. Writing
    // it to .nyc_output/out.json — the path nyc reads by default — would let one
    // shard's partial data masquerade as the whole run's.
    if (coverageData && !sharded) {
      const coverageDir = path.resolve(workingDir, config.coverageDir);
      const nycDir = path.resolve(workingDir, config.nycOutputDir);

      if (!fs.existsSync(nycDir)) {
        fs.mkdirSync(nycDir, { recursive: true });
      }
      if (!fs.existsSync(coverageDir)) {
        fs.mkdirSync(coverageDir, { recursive: true });
      }

      const coveragePath = path.join(nycDir, 'out.json');
      fs.writeFileSync(coveragePath, JSON.stringify(coverageData));
      console.log(`Code coverage data written to ${coveragePath}`);
    }

    await browser.close();

    const reportPath = emitReport({
      endedAt,
      notRun,
      recordingFailed,
      recording: recordingInfo,
      contracts: contractsBlock,
      coverageFile: sharded && coverageData ? COVERAGE_FILE : null,
      coverage: coverageData ? { file: path.join(config.nycOutputDir, 'out.json') } : null,
      coverageData,
    });

    // The run-complete block is always the last output of a completed run
    console.log('');
    console.log(formatRunComplete({
      testStatus,
      handlers,
      durationMs,
      appReadyMs,
      warmupMs,
      webServerMs,
      notRun,
      stoppedEarly,
      maxFailures: config.maxFailures,
      reportPath,
      cpuThrottle: throttleRate,
      repeat: repeating ? repeatCount : null,
      viewports: viewportSummary,
      memory: memoryReport('completed'),
    }));

    return hasFailures;

  } catch (error) {
    if (error?.usage) throw error;
    const message = error && error.message ? error.message : String(error);
    const diagnostic = config ? explainError(error, config) : null;
    const reportPath = emitReport({ error: { message, diagnostic: diagnostic ?? null } });
    if (partialStatus.length > 0) {
      const durationMs = startedAt ? Date.now() - startedAt : 0;
      console.log('');
      console.log(formatRunComplete({
        testStatus: partialStatus,
        handlers: partialHandlers,
        durationMs,
        appReadyMs,
        warmupMs,
        webServerMs,
        reportPath,
        cpuThrottle: throttleRate,
        repeat: repeating ? repeatCount : null,
        memory: memoryReport('interrupted'),
      }));
      console.log('\nRun interrupted before completion — results above are partial.');
    }
    console.error(`Error running tests: ${message}`);
    if (diagnostic) {
      console.error(`\n${diagnostic}`);
    } else if (error && error.stack) {
      console.error(`\n${error.stack}`);
    }
    if (error && typeof error === 'object') {
      error.reported = true;
    }
    await stopRecorder();
    // Stated as a fact, not as the cause: a dead encoder can disrupt the run
    // that follows it, and reporting only the downstream error would leave the
    // first thing that broke unmentioned.
    if (stopOutcome && !stopOutcome.ok) {
      reportRecordingFailure(stopOutcome.reason);
    }
    if (browser) await browser.close();
    throw error;
  } finally {
    await server?.stop();
  }
}
