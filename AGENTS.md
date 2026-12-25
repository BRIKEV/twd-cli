# AGENTS.md

Guidance for any AI agent working in this repository (Claude Code, Codex, Cursor, Copilot and others). `CLAUDE.md` only imports this file, so edit this one.

## Contributing Changes

**To add a feature, fix a bug, change behavior, or do a docs or chore change, you must follow the `contributing` skill: [`.claude/skills/contributing/SKILL.md`](./.claude/skills/contributing/SKILL.md).** In Claude Code, run `/contributing <issue number>`. In any other agent, read that file before doing anything else and follow its phases in order. Releases and dependency bumps do not need it.

## Project Overview

twd-cli is a CLI tool for running TWD (Test While Developing) browser-based tests using Puppeteer in CI/CD environments. It's an npm package that launches a headless browser, navigates to a dev server, and executes tests registered via the `twd-js` framework.

## Commands

- `npm test` — Run tests in watch mode (vitest)
- `npm run test:ci` — Run tests once with V8 coverage
- `npm run execute:cli` — Run the CLI locally (`node ./bin/twd-cli.js`)
- `npm run lock:linux` — Regenerate package-lock.json inside a Linux node:24 container (Docker must be running). Required after dependency updates: npm on macOS never installs the wasm32-wasi optional packages, so it leaves their transitive deps (`@emnapi/*`) stale in the lock, which breaks `npm ci` on Linux CI.
- `npx twd-cli run` — Run TWD tests (the user-facing command)

## Architecture

The codebase is a small ESM-only Node.js CLI. `bin/twd-cli.js` and `src/index.js` are the spine; every other file in `src/` is a single-purpose helper with a matching `tests/*.test.js`.

**`bin/twd-cli.js`**: CLI entry point. Parses `process.argv` for the `run` command via `src/parseArgs.js`, calls `runTests()`, and exits with code 0 (pass) or 1 (failure).

Help is resolved **first**, before either parser runs and before the dynamic `import('../src/index.js')`: a bare `twd-cli`, `help` (optionally `help <command>`), `--help` or `-h` as the command, or `--help`/`-h` anywhere after `run`/`merge`. That ordering is the whole point — the imports are dynamic so that `merge` never loads puppeteer, and the help path has to preserve the property. Before this existed `run --help` was an unknown token the parser dropped, so it **ran the entire suite**. Help goes to stdout with exit 0 and leaves the process to drain instead of calling `process.exit`, so a piped stdout cannot truncate it. An unknown command is a usage error: stderr, exit 1.

**`src/changedTests.js`**: `resolveChangedTitles(ref, cwd)` shells out to git (`execFileSync` with an argument array, never a string — a ref is user input) and returns the `it()` titles this branch added or changed, to feed the same filter path `--test` uses. `extractTitles(source)` is the pure half. Test files are identified by the **suffix** `*.twd.test.*`, never by directory: the examples use `src/twd-tests`, `app/twd-tests` and `src/twd-test` between them, and the suffix also keeps a project's Vitest suite — which uses `it()` too — from contributing titles. Diffs to the **working tree** (`git diff <base>`, no second ref) and adds untracked test files, so uncommitted work counts; in CI the tree is clean and this is identical to `<base> HEAD`.

**`src/parseArgs.js`**: `parseRunArgs(argv)` returns `{ testFilters, changedSince, record, shard, reportDir, noReport, updateSnapshots, ci, cpuThrottle, repeat }`. Supports `--test` (repeatable substring filter), `--changed-since`, `--report-dir`, `--no-report`, `--cpu-throttle`, `--repeat`, and the recording flags `--record`, `--record-dir`, `--record-speed`, `--record-pace`. `repeat` is `null` when the flag is absent. `--repeat <n>` accepts a positive integer in either value form and throws otherwise, the way `--cpu-throttle` does. `--repeat` together with `--record`, `--shard`, `--update-snapshots` or `--ci` is refused in the parser, before launch and before the report folder is cleaned; `record.enabled: true` in the config is refused in `runTests` above `cleanReportDir()` with a message naming that config key. While repeating, the page reloads between rounds (ids are random per load, so rounds join on registration index), `retryCount` is forced to 1, `maxFailures` counts distinct tests that have failed rather than failed rounds, and coverage, contract validation and layout snapshots are skipped (the snapshot injection sets `__TWD_SNAPSHOTS__` to false). A test that failed any round fails the run. `run.json` keeps one row per test and adds `runs` and `passes`, plus `repeat` on the run header; the console counts tests, not rounds, and the console block and both report views call out tests that both passed and failed. Each accepts both `--flag value` and `--flag=value`; a value starting with `--` is refused, so `--test --record` cannot swallow the flag after it. The returned `record` object is passed to `runTests()` as `recordOverrides` and wins over the config file. `parseReportArgs(argv)` parses `twd-cli report [<dir|run.json>] [--format <f>]` into `{ input, format }`, defaulting `format` to `markdown` and rejecting anything outside `REPORT_FORMAT_CHOICES`.

`RUN_FLAGS`, `MERGE_FLAGS` and `REPORT_FLAGS` are the exported list of what each parser recognises, and they do two jobs: `tests/usage.test.js` derives the expected `--help` contents from them, and the "Did you mean" suggestion picks from them. A flag added to a parser has to be added to its list and given a help line in `src/usage.js`, or the suite fails.

Any `--`-prefixed token no branch claimed makes the parser **throw** — `twd-cli run: unknown option --tests`, a suggestion when one is close, and a pointer at `--help` — so the bin's existing catch prints it to stderr and exits 1 without running anything. This is what makes `--help` reliable rather than cosmetic: a flag the bin forgets to route fails loudly instead of running the suite, which is exactly what `run --help` used to do. The suggestion is a prefix match first (`--output` → `--out`), otherwise the nearest flag within **two** edits; the budget is tight on purpose because `--out` passed to `run` must not come back as "Did you mean --ci?". Positionals keep their old treatment: `merge` takes the first as `<dir>`, `run` ignores them.

The numeric guards on the two recording flags differ **on purpose**, so do not harmonise them: `--record-pace` accepts `>= 0` because 0 is the documented way to turn pacing off, while `--record-speed` accepts `> 0` because a playback multiplier of 0 is meaningless. Grouping pace's 0 with negatives is what made `--record-pace 0` a silent no-op that fell back to the 300ms default while the same value in `twd.config.json` worked. A falsy override must survive the `{ ...config.record, ...recordOverrides }` merge in `src/index.js` for the same reason.

`--cpu-throttle` is a third guard, `>= 1`, and unlike the two above it **throws** instead of dropping a bad value, the way `--shard` does. A dropped rate is a full-speed run the caller believes was throttled, and "it passes under throttling" is the conclusion the flag exists to make trustworthy. It returns `null`, not `1`, when absent, because `runTests` resolves `cpuThrottle ?? config.cpuThrottle` and a default here would shadow the config.

**`src/usage.js`**: `globalUsage()`, `runUsage()`, `mergeUsage()` — one template string each, a shared header that states the two value forms once. Deliberately no formatting library. The blocks are read by agents pasting `--help` into a prompt as much as by people, so every flag is on its own line with its default.

**`src/config.js`**: `loadConfig()` reads `twd.config.json` from `process.cwd()`, merges it with defaults (url, timeout, navigationTimeout, coverage, coverageDir, nycOutputDir, headless, puppeteerArgs, retryCount, protocolTimeout, maxFailures, chunkSize, cpuThrottle, record), and returns the merged config. Falls back to defaults if the file is missing or unparseable.

`--changed-since` deliberately makes a zero-match run exit **0**: it is a query, and an empty result is a normal CI outcome. `--test` keeps its exit 1, because a filter you typed is an assertion and a typo must not look like a pass. For the same reason the "matched no tests" warning is raised only for filters the user actually typed — a computed title matching nothing is unactionable noise.

`navigationTimeout` (default `30000`, Puppeteer's own default) is passed to both `page.goto` calls, the first load and each `--repeat` reload. It is separate from `timeout` on purpose: `timeout` defaults to 10 s and only covers the `#twd-sidebar-root` wait, so reusing it would have shortened the navigation limit for apps that load in 10 to 30 s. `0` disables it. A navigation timeout gets its own diagnostic in `src/diagnostics.js` naming this key.

`appReadyMs` is the time from just before the first `page.goto` until `#twd-sidebar-root` appeared, plus every `--repeat` reload. It is measured in `runTests`, stored on the shard entry in `run.json`, and printed as `App ready: Xs | Tests: Ys` on its own line under `Duration` (never by changing the `Duration` line). `run.testsMs` is `durationMs - appReadyMs`, derived in `finalizeReport` next to `run.appReadyMs`; the console and the renderers compute the same subtraction themselves. `finalizeReport` copies it to `run.appReadyMs` only for a single-shard report and strips any run-level value first, because `merge` passes the first shard's run header back through it; that is the whole of the shard support, on purpose. A merged report shows no split, and a run that crashed before the app was ready has no field at all.

`tests[].durationMs` is measured **in the page**, inside `runChunk`: `onStart` stamps `performance.now()` and `onPass`/`onFail` read the difference, so it covers the hooks and every retry attempt and needs nothing from twd-js. A result with no `onStart` gets no field instead of `NaN`. Skipped tests never start, so they have none, and `--repeat` rows have none either because `tallyToStatus` builds its own row.

`protocolTimeout` (default `300000`, 5 min) is passed to `puppeteer.launch` and bounds each chunk's CDP call. `maxFailures` (default `10`) stops the run after that many cumulative test failures; set to `0` to disable. `chunkSize` (default `10`) controls how many tests run per browser call.

**`src/cpuThrottle.js`**: `parseCpuThrottle(value, source)` validates a CPU throttling rate for both `--cpu-throttle` and `cpuThrottle`, so the two refuse the same values in the same words. Puppeteer asserts `>= 1` itself, but only after the launch. `cpuThrottle` (default `1`, full speed) is checked even when the flag overrides it, so a bad value fails on a laptop and not first in CI, where nobody passes the flag.

`retryCount` counts **attempts**, not retries: twd-js loops `for (attempt = 1; attempt <= retryCount; …)`. `1` means no retry. `0` does not mean "no retries": the loop body never runs, twd-js calls `onFail(test, null)`, and the in-page `onFail` here reads `err.message` off that `null`, so the first chunk throws and the run dies with `TypeError: Cannot read properties of null (reading 'message')`. Say `1` wherever docs tell someone to turn retries off, as `docs/cpu-throttling.md` does.

`record` (`DEFAULT_RECORD`) is the only **nested** config key, so the merge goes two levels deep: `record` merges over `DEFAULT_RECORD`, and `record.viewport` merges over the default viewport. A flat spread would wipe sibling defaults. Recording is off by default and never runs unless explicitly requested.

**`src/viewportPlan.js`**: responsive runs. `planViewportPasses()` turns what the page reports (`TestRunner#viewportScope()` from twd-js, read inside `readRegisteredHandlers` so the page round-trips do not change) into ordered passes: the tests in scope at the current size, then one pass per remaining declared viewport at `sizeForViewport()` (base width if in range, else `maxWidth`, else `minWidth`, with `viewportSizes` merged over it). **Each test runs once**, so `run.json` keeps one row per test and `merge`/shards are untouched. Which test belongs to which viewport is always twd-js's answer; never reimplement the matching rules here. Load-bearing details:

- **No reload between passes.** A reload mints new test ids. `page.setViewport()` is enough, because `matchMedia` follows it.
- **After each resize, `readCurrentScope` must contain the whole pass**, or the run throws naming the viewport, the size and the app's range. Without it a bad `viewportSizes` would make `runByIds` silently run nothing.
- **`readRegisteredHandlers` returns `{ handlers, viewports }`, and `toRegistry()` also accepts a bare array**, the shape before viewports. Many tests mock that call with an array; keep both readable.
- **Tests for undeclared names are `status: "skip"`, `skipReason: "viewport"`, pushed before the first chunk and counted in `executed`**, so `executed + notRun = selected` still holds.
- **Recording runs only the first pass** (the video has one size) and reports the rest as skipped; **`--repeat` leaves them out** and narrows `baseIds`/`filteredIds`, because it reloads and joins rounds by position.
- Chunks never straddle two passes. With no viewports the plan is a single pass of `baseIds` and nothing in the output changes.

**`src/warmup.js`**: `"warmup": true` loads the app's lazy screens before the tests, so a cold dev server compiles them then and not during the first test that visits each one. `warmUpLazyEntries({ page, url })` asks the dev server for its lazy entries (`<url>/__twd/lazy-entries`, served by the `twd()` plugin of twd-js; the path and the `{ entries: string[] }` shape are a contract with that package), imports each one in the page with a plain `import()`, and asks again until a round finds nothing new, because loading a lazy page is what makes the server find the lazy tabs inside it. Load-bearing details:

- **The run reloads the page after a warm-up that loaded something.** The tests must start from the page they would have had without one: no module already evaluated, coverage counters at zero. Without the reload, modules no test touches show up as partly covered. `warmupMs` covers the imports and that reload.
- **A warm-up never fails a run.** No endpoint (older twd-js, no plugin, not Vite) is a `Warm-up skipped` warning and the run carries on; a dev server without the endpoint answers with `index.html`, so "not the expected JSON" means "no list", not an error. An entry that throws on import is listed (first five) and skipped.
- **Only paths on the app's own origin are imported.** `fetchLazyEntries` drops anything that is not a root-relative path, because the page imports whatever is listed.
- **`warmupMs` travels exactly like `appReadyMs`**: on the shard entry, copied to `run.warmupMs` for a single-shard report only, and `run.testsMs` is `durationMs - appReadyMs - warmupMs`. The console line gains `| Warm-up: Xs |` and the renderers a column, only when the run warmed up, so a run without it prints what it always has.
- It runs after the first `#twd-sidebar-root` wait and before the recording framing and the test enumeration, since a reload mints new test ids.

**`src/webServer.js`**: `webServer: { command, timeout }` starts the dev server when `url` does not answer. `runTests` validates it next to `cpuThrottle`, starts it right before `puppeteer.launch` and stops it in its `finally`. Load-bearing details:

- **Its signal handlers must be registered before the browser launches.** The server runs in its own process group, so Ctrl+C never reaches it, and puppeteer answers SIGINT with `process.exit(130)`, which skips the `finally`. The `exit` listener is what kills the group then.
- **A server that was already up is never stopped**, and no signal handler is registered for it.
- **`stop()` waits for the child's `close`, not `exit`**: `exit` is only the shell, `close` means every process holding the output pipes is gone.
- **`node_modules/.bin` of the current folder and its parents is put first in the command's `PATH`**, as npm does for scripts. The composite actions run the twd-cli binary directly, so without it a bare `vite` works under `npx` and fails in CI.
- **`webServerMs` is never part of `durationMs` or `testsMs`**: `Duration` starts at the navigation, as it always has, so adding the key must not look like slower tests. It is stored per shard and copied to the run header for a single-shard report only, and is absent when the server was already up.

**`src/memory.js`**: `--memory` (beta). One source for every number, `performance.memory.usedJSHeapSize`, with `--enable-precise-memory-info` appended to `puppeteerArgs` only under the flag. Load-bearing details:

- **The default run is untouched.** The chunk `page.evaluate` gets its third argument (`sampleHeap`) only under `--memory`, so a normal call keeps its exact shape, and no CDP session is opened.
- **Baseline, then a forced GC (`HeapProfiler.collectGarbage`) after every chunk.** The baseline is taken in the non-repeat branch, after the warm-up reload and the enumeration. Per-test samples are read in `onStart`/`onPass`/`onFail` without a GC, travel out on the entry as `heap`, and are stripped in Node before the row reaches `run.json`.
- **"growing" is judged from the first chunk, not the baseline** (`GROWTH_RULE`, provisional): the first chunk includes loading the code of the first screens. On the 60-test example app the retained heap creeps up about 0.15 MB per chunk of 5 in most steps, which only the 5 MB floor keeps "stable"; recalibrate against real apps before tightening it. The marker is the chunk with the largest rise when it is at least `jumpFactor` (4) times the median rise (`growthPattern: "jump"`); otherwise the first chunk (`"steady"`). Measured on a 209-test back office: a steady leak's largest rise was 1.5 to 2x the median (noise, so 2 flipped between runs), a localized one 27x. A share-of-total-growth rule was considered and rejected: it depends on the chunk count (with 4 chunks every steady rise is a third of the total) and splits a leak whose tests span several chunks. Picking the start of the last rising streak, the first version, put the marker on a flat stretch after one small dip, and picking only the largest rise would land on noise for a steady leak. The console lists at most `MAX_LISTED_CHUNKS`, then condenses to first, before-marker, marker and last.
- **Refused with `--repeat` and recording** in the parser, and in `runTests` above `cleanReportDir()` for direct callers and `record.enabled` in the config. Shards each write their own `memory.json`; `merge` ignores it.
- `memory.json` is in `OWNED_ENTRIES`, and is written from the `catch` path with `outcome: "interrupted"`, like `run.json`.

**`src/version.js`**: `cliVersion()` reads the installed package's version from its own `package.json`, for `run.json`'s `run.twdCliVersion`. Returns `null` under a mocked `fs` or a broken install; the report treats that as unknown rather than crashing.

**`src/needsAttention.js`**: `needsAttention(report)` is the one ordered list of what broke: failed tests (each paired with its snapshot capture when the error names one), remaining snapshot failures, and contract results in `mode: "error"`. Both renderers below read it, so the HTML and markdown views can never disagree about what needs attention. `contractWarnings(report)` is the equivalent list for non-fatal contract issues (warn-mode failures and any mode's warnings).

**`src/reportMarkdown.js`** / **`src/reportHtml.js`**: render a `run.json` report (as built by `src/runReport.js`) into `summary.md` / `index.html`. Both drive their failures section from `needsAttention()`; `reportHtml.js` also inlines snapshot captures as data URIs via `loadSnapshotImages()` (`src/reportFiles.js`), so the HTML file is self-contained and safe to upload as a single CI artifact.

**`src/reportCommand.js`**: `renderReport({ input, format })` backs `twd-cli report [<dir|run.json>] --format markdown|html|json`. It reads a saved report via `readReport()` (which enforces `REPORT_SCHEMA_VERSION`) and renders it in the requested format to stdout. The command exits 1 only when the report is missing or unreadable.

**`src/index.js`**: `runTests({ testFilters, recordOverrides })` is the main orchestrator:
1. Loads config via `loadConfig()`, resolves report options, and cleans the report folder via `cleanReportDir()`, before anything else (including the ffmpeg probe and the browser launch), then overlays `recordOverrides` onto a **copy** of `config.record` (never mutate it, it can be the shared `DEFAULT_RECORD` object). `record.dir` defaults to `<report dir>/recordings` when unset. The CPU throttle is resolved and validated here too, flag over config, before `--changed-since` can return early
2. Probes ffmpeg via `assertFfmpegCapable()` when recording, before anything expensive, so an unusable binary fails fast instead of after launch and navigation. It checks the **capability**, not the version: `ffmpeg -h muxer=mp4` must list every movflag puppeteer will pass
3. Launches Puppeteer with configured headless mode and args, then, when the effective CPU throttle is above 1, calls `page.emulateCPUThrottling(rate)` on the new page and prints a `CPU throttling: Nx` line. It happens before the navigation, so the app boots throttled too, and the run-complete block repeats it as `CPU throttle: Nx` under the duration it inflates
4. `page.setViewport(recording ? record.viewport : config.viewport)` — every run gets an explicit viewport, `1280x800` normally and `1280x1600` while recording
5. Navigates to the configured URL (default: `http://localhost:5173`)
6. Waits for `#twd-sidebar-root` selector (indicates app + TWD are ready)
7. Injects the framing stylesheet when recording, hiding the sidebar and resetting the html margin twd-js sets inline
8. Enumerates all registered test handlers and computes pre-order execution order
9. Resolves `--test` filters and any `--changed-since` titles into the id list to run, as one OR'd set. `--changed-since` itself is resolved back at step 1, **before** the ffmpeg probe and the browser launch, so a branch that changed no tests exits 0 needing neither a dev server nor ffmpeg
10. Starts the screencast when recording. This happens **after** filter resolution, because `page.screencast()` fixes the output path up front and the filename is derived from the tests that survived the filter (`src/recordFilename.js`)
11. Runs tests in ordered chunks via `runByIds(chunkIds)`, with chunk size controlled by config; accumulates results in Node so the run can stop after `maxFailures` failures and partial results survive a timeout or crash
12. Stops the recorder through `stopRecording()`, which never awaits a stop whose encoder is already known dead, then reports the artifact — but only after checking the file has bytes on disk. A resolved `stop()` is not evidence of a usable video (see the recording notes below). An mp4 is converted to H.264 before its size is read
13. Optionally collects `window.__coverage__` and writes it to `.nyc_output/out.json` (skipped whenever the run has failures, including an early bail)
14. Closes the browser, then calls `emitReport()` to write the report folder (`run.json`, plus `index.html`/`summary.md` per `report.formats`). `emitReport` never throws: a write failure is a warning and cannot change the exit code or mask the original error (see Report gotchas below)
15. Prints a relay-style summary block (`formatRunComplete` in `src/testSummary.js`) as the last output: passed/failed/skipped counts, duration, failed tests with `suite > test` paths and error messages, retried tests, "Not run" count if stopped early, and a final `Report: <path>` line when a report was written. Known infrastructure errors (dev server down, sidebar missing, protocol timeout, Chrome launch failure) get actionable diagnostics from `src/diagnostics.js`
16. Returns boolean `hasFailures`

**`src/recorder.js`** holds the screencast wrapper: `assertFfmpegCapable()` (pre-flight probe), `createFfmpegLog()` (a puppeteer `logger` that captures ffmpeg's stderr), `FRAMING_CSS` / `applyRecordingFraming()`, `startRecording()` which creates the output dir and calls `page.screencast()`, `watchRecorder()` / `stopRecording()` which keep a dead encoder from hanging the run, and `transcodeForPlayback()` which re-encodes the finished mp4 to H.264.

### Recording gotchas

These are load-bearing and easy to undo by accident:

- **`stopRecorder()` must run before `browser.close()` on both the success and `catch` paths, and at most once.** If the browser closes first, ffmpeg is orphaned and the file is truncated. The closure nulls `recorder` before awaiting, so a throw between the success-path stop and `browser.close()` cannot double-stop.
- **`record.ffmpegPath` has to reach `page.screencast()`, not just the probe.** Puppeteer spawns its own ffmpeg and defaults to a bare `ffmpeg` on PATH, so forwarding only to the probe produces a passing pre-flight followed by a raw `spawnSync ffmpeg ENOENT`.
- **A 0-byte output is a normal outcome, not a crash.** Puppeteer's frame pipeline buffers with `bufferCount(2, 1)` and Chrome only emits screencast frames on a compositor update, so a suite that never repaints (or an empty run) finishes cleanly with an empty file. `recordedFileSize()` gates the success line on real bytes.
- **`record.viewport` is what the video contains, and its height is load-bearing.** Puppeteer captures exactly the viewport: no scrolling, no letterboxing, so anything below the fold is absent and nothing in the run says so. The default is `1280x1600`, taller than a screen on purpose — at `720` a real recording cut the page above the list the tests asserted on, and only watching the video revealed it. Both axes must stay **even**, because the H.264 conversion uses `yuv420p`.
- **`viewport.deviceScaleFactor` does not affect the video.** Puppeteer measures the recording with `deviceScaleFactor` forced to 0, so the emulated factor never reaches the encoder, but it *is* live on the page during the run. Default is `1`. Puppeteer's actual output-size knob is `scale`, which this feature does not expose.
- **Never `await recorder.stop()` on an encoder that may already be dead.** Puppeteer's `stop()` ends on `await new Promise(r => this.#process.once('close', r))`. If ffmpeg already exited, that event fired long ago and the listener is never called again, so the await is permanent — it cost a whole CI job once. `watchRecorder()` learns of the death from the stream ending (the recorder is a `PassThrough` fed by ffmpeg's stdout — the child process itself is private), and `stopRecording()` skips the await in that case and bounds it with `STOP_TIMEOUT_MS` otherwise.
- **`watchRecorder()` calls `stop()` the instant the encoder dies, and that call is load-bearing.** Aborting puppeteer's frame pipeline is the only thing that ends the `ffmpeg failed to write` line-per-frame spam. It is deliberately not awaited, for the reason above.
- **ffmpeg's stderr only exists on puppeteer's debug channel.** `puppeteer.launch({ logger })` is the seam; `createFfmpegLog()` filters on `DEBUG_PREFIXES.ffmpeg` and **delegates every other prefix to puppeteer's exported `debug`**, because `launch` does `options.logger ??= debug` and swallowing the rest would silently disable `NODE_DEBUG`. The logger is passed only while recording. `logger` is marked `@experimental` upstream.
- **The required movflags are puppeteer's, not ours.** `REQUIRED_MOVFLAGS` mirrors `ScreenRecorder#getFormatArgs` in puppeteer-core, so re-read that method on a puppeteer bump. This is why the preflight probes `-h muxer=mp4` rather than pinning a version floor — a floor written from one measurement ("7 or newer") was already wrong on the second.
- **The screencast's own output does not play outside Chrome.** Puppeteer feeds ffmpeg PNG frames with no `-pix_fmt`, so RGB rides into VP9 and the file lands as vp9/`gbrp` in an mp4 container. QuickTime and Preview open neither. `transcodeForPlayback()` re-encodes to h264/`yuv420p` in place after the run; measured on a real capture it also cut 202805 bytes to 49222. Failure there is a warning, never fatal — the untranscoded file is still a correct recording.

### Report gotchas

These are load-bearing and easy to undo by accident:

- **`cleanReportDir` removes only `OWNED_ENTRIES` and `shard-*`, never the directory itself.** `report.dir` may point at a user's own folder, so the clean step deletes exactly the files this tool writes (`run.json`, `coverage.json`, `index.html`, `summary.md`, `recordings/`, `snapshots/`, any `shard-N/`) and leaves everything else, the directory included, untouched.
- **`cleanReportDir` only acts when `run.json` is already in the folder.** That file is the marker that this folder has been a twd report before; without it, a same-named `index.html` or `summary.md` sitting in `report.dir` is presumed to be the user's own and is left alone. The first run into a fresh `report.dir` therefore cleans nothing (there is nothing of ours there yet), and every run after that one cleans normally because `writeReportFolder` always writes `run.json`.
- **`emitReport` never throws.** A report that cannot be written, or a folder that cannot be cleaned first, is a warning on stderr; it cannot change the run's exit code or mask the original error. The same rule applies to `merge`.
- **`outcome` must agree with the exit code.** `finalizeReport` (`src/runReport.js`) sets `outcome: "failed"` not just on a failed test but on an error-mode contract failure, `stoppedEarly`, or `recordingFailed` on a green suite, so a passing test run with a broken recording or a contract violation still reports `"failed"`, never `"passed"`.
- **The report is written from the `catch` path too.** A crash mid-run writes `outcome: "interrupted"` with `error` populated, using whatever partial results were gathered, and `merge` refuses to merge an interrupted shard rather than average it into a false summary.
- **`merge` reads and stages before it cleans.** `--out` may be the same folder `merge` is reading shards from, so it copies everything into a `<out>.tmp-merge` staging folder first, only then cleans `outDir`, and always removes the staging folder in a `finally`, including on a throw.
- **Sharded runs always write a report.** `--no-report` and `"report": false` are ignored (with a warning) under `--shard`, because `merge` needs every shard's artifact to explain a gap; a silently missing shard report would look identical to a shard that never ran.

## Composite actions

`.github/actions/run` and `.github/actions/record` are siblings and should stay
shaped alike. Both assume the app is **already served** at the url in
`twd.config.json`, or that its `webServer` key starts it — starting a dev server belongs to the caller's workflow, not
to the action.

`run`'s `report-dir` input defaults to **empty**, not `.twd/report`: a non-empty
default was always passed to `--report-dir`, which unconditionally overrode
`report.dir` from `twd.config.json` even when the caller never set the input.
The "Resolve the report directory" step mirrors the CLI's own fallback (input,
then `config.report.dir`, then `.twd/report`) purely so the job-summary,
upload and PR-comment steps know where to look. The `run` step itself only
passes `--report-dir` when the input is non-empty, exactly like `record` never
overrides `record.dir` unless asked.

Conventions that are load-bearing in both:

- **Workflow policy stays with the caller.** The trigger, the PR comment, the
  label, `timeout-minutes` and `continue-on-error` are per-repo decisions. An
  action that comments on a PR also needs `pull-requests: write`, which a caller
  should grant deliberately rather than inherit.
- **Every `${{ }}` reaches a script through `env:`**, never interpolated into a
  `run` body, and multi-value inputs are built into a bash **array** so a title
  containing spaces or quotes stays one argument.
- **Third-party actions are pinned by commit SHA** with a `# v4`-style comment.
- **`if: always()` on the upload steps**, so a failed run still surfaces its
  partial evidence without turning the job green.

`record` installs ffmpeg **8.x** from BtbN's `n8.1` build rather than apt:
ubuntu-24.04 ships 6.1.1, which rejects the `-movflags hybrid_fragmented`
puppeteer passes. The `gpl` variant also carries `libx264` for the H.264
conversion, so one download covers both. There is deliberately **no capability
check in the action** — that lives in the CLI preflight, so every user gets it
and not only Actions users. The bundled build is Linux-only; other runners get a
warning and skip.

`record` installs its `cli-version` in `$RUNNER_TEMP`, outside the project, and
runs that copy and its puppeteer by path. Do not go back to `npx`: it fails in
pnpm projects, and in projects whose `devEngines` name another package manager.

`clip-count: 0` is a success, not a failure: a branch that changed no tests has
nothing to record. That is why the upload step is skipped at zero rather than
running with `if-no-files-found: error`.

**`test-example-app/`** — A React demo app with TWD tests integrated, used for manual testing/demonstration. Not part of the published package or test suite.

## Testing

Tests are in `tests/` and use vitest, one file per `src/` module. The suite mocks `fs` to test config loading and mocks Puppeteer to test the run flow. Coverage is configured for `src/**/*.js` only.

No test may require a real ffmpeg binary or a real browser: `node:child_process` and `page.screencast` are always mocked. `tests/webServer.test.js` starts tiny `node -e` HTTP servers, because process groups and signals cannot be mocked usefully. The other file that spawns a real process is `tests/cli.test.js`, which runs `bin/twd-cli.js` under `node` with `execFile` to assert exit code and stream for real — the `run --help` bug was invisible to every unit in isolation. Every case in it returns before the dynamic import of `src/index.js`, so no browser is involved, and a regression to running the suite fails on exit code alone because there is no dev server. `tests/runTests.test.js` mocks the two ffmpeg-spawning helpers but deliberately runs the **real** `watchRecorder` / `stopRecording`, because the hang they prevent only appears in the wiring — its recorder stand-ins are real `EventEmitter`s for that reason, since production is handed a `PassThrough`. Note that `vi.mock('fs')` auto-mocks `fs.statSync` to return `undefined`, so anything reading a `Stats` has to tolerate that.

`tests/reportFixtures.js` is the shared builder for a `run.json`-shaped report object, so every test that needs one (renderers, `needsAttention`, merge, the report command) builds it from the same shape instead of hand-rolling a fixture that drifts from the real schema. `tests/reportFolder.test.js` uses a real temporary directory rather than the mocked `fs`, because `cleanReportDir`'s "never delete what it does not own" guarantee is exactly the kind of thing a mock cannot catch getting wrong.

## Releases

The version bump is its own PR to `main`: `package.json`, the lockfile
regenerated with `npm run lock:linux`, and a hand-written `CHANGELOG.md` entry.
The `conventional-changelog` script in `package.json` is **not** used — entries
are written by hand, and tags stopped tracking it after v1.1.15.

`package-lock.json` carries the version in **two** places, the top-level
`version` and `packages[""].version`. Both have to move.

So does the `cli-version` default in `.github/actions/record/action.yml`. Miss
it and the action keeps invoking the previous CLI: 1.8.1 shipped the
`--changed-since` fix while that default still read 1.8.0, so pinning the action
to the new tag recorded nothing on the monorepo PR the fix was for. A published
tag cannot be corrected afterwards — the bump only reaches the tag carrying it.

Publishing is driven by a GitHub Release, not by `npm publish` locally.
`publish.yml` triggers on `release: published` and routes prereleases to the
`beta` dist-tag via `github.event.release.prerelease`, so `npm install twd-cli`
keeps resolving to the stable version.

**Publishing takes two steps, and a green workflow is only the first.** The job
authenticates with npm **Trusted Publishing** — a GitHub OIDC token, no
`NPM_TOKEN` — and runs `npm stage publish`, which uploads the tarball and defers
proof-of-presence. The version is **not live** at that point. Finish it by
approving the stage in npm's UI, or with `npm stage approve <stage-id>`
(`npm stage list` to find it, `npm stage reject <stage-id>` to discard). That
deferral is deliberate: the credential CI holds can stage a release but cannot
complete one.

Two consequences worth remembering:

- `npm stage publish` needs **npm 11.15.0 or newer**, and `node:24` ships
  11.13.0, so the workflow upgrades npm before publishing. Do not remove that
  step.
- The trust is registered against this repository **and the workflow filename**
  (`publish.yml`). Renaming or moving that file revokes it, and it has to be
  re-registered on npm. Because `release` events run the **default branch's**
  copy of a workflow, an edit to `publish.yml` only takes effect once it is on
  `main` — never on the release branch that needs it.

### Release title convention

- **Stable: the title is exactly the tag.** `v1.4.0`, `v1.3.1`, `v1.3.0`. No
  subtitle, no feature name.
- **Prerelease: tag plus a short descriptor and `(beta)`.** For example
  `v1.4.0-beta.1: video recording (beta)`, `v1.3.0-beta.1 — AI-friendly output
  (beta)`.

The release *notes* carry the detail either way; the title does not.

### When the release event does not fire

`publish.yml` has no `workflow_dispatch`, so its only trigger is an event that
cannot be replayed. This has failed at least once (v1.5.0): the Release was
created correctly, non-draft and non-prerelease, but no run appeared and nothing
reached npm. Deleting and recreating the Release object did not re-fire it
either. The fallback is to publish from a clean `main` checkout with
`npm publish --access public`, which needs no CI — but note that the trusted
publisher grants CI the `npm stage publish` permission only, so a local publish
authenticates as **you**, not as the trusted publisher, and needs your own
credentials plus 2FA.

## Key Dependencies

- **puppeteer** — Browser automation (launches Chrome/Chromium)
- **twd-js** — not a dependency of this package; the user's app bundles it, which provides the in-browser `__testRunner` and `#twd-sidebar-root` this CLI drives
