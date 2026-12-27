## <small>1.17.0 (2026-12-27)</small>

* feat(diagnostics): a failed test says when its mocks were registered before the service worker controlled the page, and when no service worker controls the page at the moment of the failure. Before, the output only said `getMe never requested`, which points at the app instead of the startup. Thanks @Lazorisnotgood (#101, #102)
* note: the new rows need `twd-js` 1.18.0 or newer. With an older one the output is what it was

Only the output of failed tests that use mocks changes. Nothing waits or
retries, and nothing new is printed when the worker is fine.

The action's `cli-version` default moves to 1.17.0.

## <small>1.16.1 (2026-12-27)</small>

* feat(run): `run --help` is short: one line per option, 28 lines instead of 85. The rules and caveats are in the README and `docs/`, which gained the few that only the help had. Thanks @tahaakkbar (#98, #99)
* chore(deps): puppeteer 26.2.0 to 26.3.0 (#96)

Only the help text changes: options and runs behave as before.

The action's `cli-version` default moves to 1.16.1.

## <small>1.16.0 (2026-12-26)</small>

* feat(run): `"webServer": { "command": "npm run dev" }` in `twd.config.json` starts the dev server when `url` does not answer, waits for it, and stops it when the run ends, also on failure or Ctrl+C. A server that is already up is used and left running. `timeout` (default `60000` ms) limits the wait. The same command now works on a laptop, in CI and for an AI agent, with no step to start and poll the server (#93, #94)
* feat(run): a command that exits early, or a `url` that never answers, stops the run before the browser launches and prints the last lines of the server's output. The connection refused error suggests `webServer` when it is not set (#94)
* feat(report): the time the server took to start has its own line, `Dev server start: 0.8s (not in Duration)`, its own column in `summary.md` and `index.html`, and `run.webServerMs` in `run.json`. A merged report keeps it per shard (#94)
* fix(action): the `record` action no longer uses `npx`, so it works in pnpm projects and in projects whose `devEngines` name another package manager. It installs its `cli-version` outside the project, with the Chrome that version expects (#91)
* fix(contracts): a path-only `baseUrl` such as `/api` also matches mocks declared with an absolute URL, and a run where every mock was skipped warns instead of reporting success (#86)
* chore(deps): puppeteer 26.0.0 to 26.2.0, which rolls Chrome to 160 (#81)
* note: the command gets the environment of `twd-cli run`. If CI started the server with a script that sets variables, such as `VITE_COVERAGE=true`, set them on the test step. `webServer` has not been tested on Windows

Without `webServer` a run behaves as before, except for the extra line in the
connection refused error. `Duration` still starts when the page is opened, so
adding the key does not make the tests look slower.

The action's `cli-version` default moves to 1.16.0.

## <small>1.15.0 (2026-12-14)</small>

* feat(run): `--memory` (beta) measures the app's JS heap while the suite runs. The heap is read after a forced garbage collection right before the first test (after the warm-up when `warmup` is on), at the start and end of every test, and after a forced garbage collection at the end of every chunk. The run-complete block gains a `Memory:` section with the heap at start, the highest sampled value and the test running then, and the heap retained at the end with its difference from the start. Every number comes from `performance.memory`, with Chrome launched with `--enable-precise-memory-info`. See `docs/memory.md` (#78, #79)
* feat(run): when the retained heap keeps rising from chunk to chunk, the run says `retained memory growing` and lists the chunks, marking either the one chunk that added clearly more than the others (`largest rise`) or the chunk where a steady rise begins (`starts rising here`). The thresholds are provisional, and growing is a pointer to where to look, not proof of a leak (#79)
* feat(report): `--memory` writes `memory.json` to the report folder, with `verdict`, `baseline`, `highestSampled`, `final`, `retainedDelta`, `risingFromChunk`, `growthPattern`, every chunk and every test. An interrupted run writes what it measured, with `outcome: "interrupted"` (#79)
* fix(action): the `run` action calls `./node_modules/.bin/twd-cli` instead of `npx twd-cli`, and installs Chrome with the puppeteer twd-cli depends on. npx refused projects whose `package.json` sets `devEngines` to another package manager, such as pnpm projects set up with Vite+, and under pnpm `npx puppeteer` could install a different Chrome than the one twd-cli expects. The action now fails with a clear error when twd-cli is not installed in the project (#77)
* chore(deps): puppeteer 25.19.0 to 26.0.0, which rolls Chrome to 158 (#74)
* note: `--memory` cannot be combined with `--repeat` or with recording, and is refused before the report folder is touched. Under `--shard` each shard writes its own `memory.json` and `merge` does not combine them. With `--no-report` the block is printed and no `memory.json` is written

Nothing here changes an existing run. Without `--memory` no CDP session is
opened, Chrome's arguments are untouched and the output is what it was. The
`record` action still uses `npx`; moving it off npx is a follow-up.

The action's `cli-version` default moves to 1.15.0.

## <small>1.14.0 (2026-12-06)</small>

* feat(run): `"warmup": true` in `twd.config.json` loads the app's lazy screens before the tests. A dev server compiles a module the first time it is requested, so on a small CI runner the first test to visit a lazy screen could take longer than the 3s it waits for its first request, while the same suite always passed on a laptop. The run asks the dev server which modules are lazy, imports each one in the page, repeats until nothing new appears, then reloads and runs the tests. Nobody lists the screens, and a route added later is picked up by itself. See `docs/warmup.md` (#64, #70)
* feat(run): the warm-up has its own time. The run-complete line becomes `App ready: 0.9s | Warm-up: 18.5s | Tests: 10.1s`, `run.json` adds `run.warmupMs`, and `summary.md` and `index.html` gain a `Warm-up` column. `run.testsMs` does not include it (#70)
* feat(run): a warm-up never fails a run. A dev server that does not list its lazy entries prints `Warm-up skipped` with the reason and the run carries on; an entry that throws when imported is named and skipped (#70)
* note: the list of lazy entries comes from the `twd()` Vite plugin of twd-js 1.15.0 or newer, so the option needs Vite and that version. A sharded run warms up once per shard and a merged report keeps `shards[].warmupMs`

Nothing here changes an existing run. `warmup` is off by default: without it
no request is made and the output is what it was. With it, the run takes
longer in total, because every lazy screen is compiled and not only the ones
the tests visit, and the tests themselves take less. Coverage comes out the
same either way, because the page is reloaded before the tests.

The action's `cli-version` default moves to 1.14.0.

## <small>1.13.0 (2026-12-04)</small>

* feat(run): `"navigationTimeout"` in `twd.config.json` sets the limit for the page load, and for each reload under `--repeat`. It was fixed at Puppeteer's 30s, so a cold dev server on a slow CI runner could fail the run before any test started, with no way to raise it. The default stays `30000` and `0` means no timeout. It is a limit, not a wait: a page that loads in 2s still takes 2s (#64, #66)
* feat(run): a navigation timeout prints a hint that names `navigationTimeout`, instead of the bare `Navigation timeout of 30000 ms exceeded` (#66)
* feat(run): the run-complete block splits the duration in two on a new line under `Duration`, `App ready: 20.3s | Tests: 21.4s`, so a slow dev server is not read as slow tests. `App ready` is the time from the first navigation until the TWD sidebar appeared, plus every reload under `--repeat` (#67)
* feat(report): `run.json` adds `run.appReadyMs` and `run.testsMs` next to `run.durationMs`, still on schema v3. `summary.md` gains `App ready` and `Tests` columns and `index.html` shows both next to the duration (#67, #68)
* feat(report): each test in `run.json` has `durationMs`, the time it took with its hooks and every attempt, and `index.html` shows it in the all-tests list. Compare it between a local run and CI to find the tests that slow down (#68)
* chore(deps): puppeteer 25.10.0 to 25.19.0 (#59)
* note: a merged sharded report keeps the startup time per shard, under `shards[].appReadyMs`, and shows only the total duration. Skipped tests and the rows of a `--repeat` run have no `durationMs`

Nothing here changes an existing run. `navigationTimeout` defaults to the limit
that was already in place, the `Duration` line is unchanged, and the report
fields are additions. The one visible difference is the extra `App ready` line
in the console and the two extra columns in `summary.md`.

The action's `cli-version` default moves to 1.13.0.

## <small>1.12.0 (2026-11-21)</small>

* feat(run): an app that declares viewports in twd-js runs every one of them in a single `twd-cli run`. The tests in scope at the configured size run first, then the page is resized once per remaining viewport and that viewport's tests run. Each test runs exactly once and there is no reload, so test ids, `merge`, shards and the summary keep working as before (#46, BRIKEV/twd#444)
* feat(run): each viewport runs at the edge of its range (`{ maxWidth: 767 }` runs at 767). `"viewportSizes"` in `twd.config.json` sets an exact size per viewport, for example `{ "mobile": { "width": 390, "height": 844 } }`. If a size falls outside the app's range, the run stops with an error naming the viewport, the size and the range, instead of silently running nothing (#46)
* feat(run): the run prints its plan before starting (`Running 73 test(s) across 2 viewport(s)`, then one line per viewport) and a `Viewports:` line in the run-complete block. Failed tests show their viewport in the console, `summary.md` and `index.html` (#46)
* feat(report): `run.json` adds `viewports` on the run header and `viewport` on each test row, still on schema v3 (#46)
* fix(run): until now, tests tagged for a viewport that did not match the 1280x800 page disappeared from the run without a word: they were counted as executed but were in no count and no report row. A test tagged with a name the app never declared (a typo such as `deskop`) is now reported as skipped with `skipReason: "viewport"` and a warning, without changing the exit code (#46)
* note: recording runs only the viewport that matches its own size and reports the other tests as skipped; `--repeat` leaves the other viewports out of the run

Nothing changes for an app without viewports, or on a twd-js older than 1.14.0:
the output, the report and the exit code are the same as in 1.11.0. Running
every viewport needs twd-js 1.14.0 or newer.

The action's `cli-version` default moves to 1.12.0.

## <small>1.11.0 (2026-10-19)</small>

* feat(run): `--cpu-throttle <rate>` slows the browser's CPU with Chrome's own throttling, so a race a fast laptop always wins gets a chance to lose the way it does on a slow CI runner. `"cpuThrottle"` in `twd.config.json` does the same for a job that should always run slowed, and the flag overrides it. The throttle is applied before navigation, so the app boots throttled too. A throttled run says so before it navigates and again as `CPU throttle: Nx` in the run-complete block; at the default of `1` the output is unchanged. See `docs/cpu-throttling.md` (#37)
* feat(run): a rate below 1, from the flag or the config, is refused before the browser launches instead of being dropped. A dropped rate is a full-speed run you believe was throttled (#37)
* feat(run): `--repeat <n>` runs the selected tests n times in one browser, reloading the page between rounds, and lists every test that both passed and failed under `Flaky` with its pass count and last error. A flaky test still fails the run. Retries are forced off for the run so a second attempt cannot hide a flake, and `maxFailures` counts distinct failing tests rather than failed rounds (#42)
* feat(report): under `--repeat`, `run.json` adds `repeat` on the run header and `runs` and `passes` on each test, still on schema v3. `index.html` and `summary.md` list flaky tests under Needs attention (#42)
* feat(contracts): the console contract block prints only errors and warnings. `MOCK ✓` lines and the `Skipped:` list are gone, skips are a count in the summary line, and a `Source:` header appears only for a spec with something to report. The full per-mock detail stays in `run.json` and `index.html` (#38)
* fix(actions): the `run` action skips the contract PR comment on pull requests from forks, whose read-only `GITHUB_TOKEN` made the step fail with `Resource not accessible by integration` and turned a green job red (#39)
* note: `--repeat` is refused together with `--record`, `--shard`, `--update-snapshots` or `--ci`, and with `record.enabled: true` in the config. Coverage, contract validation and layout snapshots are skipped while repeating

Nothing here changes an existing run: both new flags are opt-in, and the only
default output that changes is the shorter contract block. Anything that
scraped `MOCK ✓` lines from the console should read `run.json` instead.

The action's `cli-version` default moves to 1.11.0. Nothing here needs a newer
`twd-js`.

## <small>1.10.0 (2026-09-28)</small>

* feat(report): every `twd-cli run` writes a report folder, `.twd/report/`, not just a sharded run. It holds `run.json`, a self-contained `index.html` and a `summary.md`, plus `recordings/` and `snapshots/` when the run produced any. The run-complete block ends with `Report: .twd/report/index.html`. Until now a plain run left nothing machine-readable behind, so an agent or a CI step had to scrape the console (#36)
* feat(report): `run.json` moves to schema v3 with a top-level `outcome` (`passed`, `failed` or `interrupted`), a precomputed `summary`, a `run` header, and per-test `error`, `attempts` and `recording`. `outcome` always agrees with the exit code, and an error-mode contract failure on an otherwise green suite is `failed`, so a dashboard cannot read green on a red build (#36)
* feat(report): `index.html` is triage-first: the verdict, then one "Needs attention" list holding failed tests, layout snapshot diffs and error-mode contract failures with their evidence inline, then collapsed sections for every test, contracts grouped by spec, and artifacts. It works offline in light and dark themes (#36)
* feat(report): `summary.md` lists only what broke, capped at 20 entries and sized for a PR comment. A green run is a heading and a counts table (#36)
* feat(report): a run that crashes still writes a report, with `outcome: "interrupted"`, the error and its diagnostic, and any partial results. A `--test` filter that matches nothing is `interrupted` too; `--changed-since` with no changed tests writes a `passed` report with zero tests (#36)
* feat(cli): `twd-cli report [<dir|run.json>] --format markdown|html|json` prints a saved report to stdout, for example into `$GITHUB_STEP_SUMMARY`. It exits 1 only when the report is missing or unreadable (#36)
* feat(cli): `"report": { "dir", "formats" }` in `twd.config.json`, or `"report": false`, and `--report-dir` / `--no-report` on `run`. A sharded run always writes its report, since `merge` needs it (#36)
* feat(merge): `merge` writes the same report folder (`--out` is now a directory, default `./.twd/report`), keeps each shard's recordings and snapshot captures under `shard-N/`, and refuses a shard that was interrupted (#36)
* feat(actions): the `run` action writes the report's markdown to the job summary and uploads the folder as `twd-report` (`twd-report-<index>` for a shard). Its `report-dir` input now defaults to empty, so `report.dir` from `twd.config.json` is honoured. The contract PR comment posts `summary.md` (#36)
* fix(report): writing or cleaning the report never changes the exit code; a failure there is a warning. Cleaning removes only the files twd-cli writes, and only in a folder that already holds a `run.json`, so `report.dir` pointed at your own folder is safe (#36)
* note: **`record.dir` now defaults to `<report dir>/recordings`** (`.twd/report/recordings`) instead of `./twd-artifacts`. An explicit `record.dir` is unchanged. Anything that uploads `twd-artifacts` by path needs updating; the `record` action already follows the new default
* note: `.twd/snapshot-report.html` is gone; failed layout captures are embedded in `index.html`. The sharding beta paths `.twd/run/` and `.twd/merged-run.json` are gone too, replaced by the report folder
* note: `contractReportPath` still works in this release but prints a deprecation warning. `summary.md` carries the contract results

Add `.twd/` to your project's `.gitignore`: the folder is rewritten on every
run. The behaviour change to check before upgrading is the recording default.
A workflow that uploads `./twd-artifacts` by path will find it empty.

The action's `cli-version` default moves to 1.10.0. Nothing here needs a newer
`twd-js`.

## <small>1.9.0 (2026-09-24)</small>

* feat(cli): `--help` answers without running anything. `npx twd-cli run --help`, `merge --help`, a bare `twd-cli`, `help`, `help <command>`, `--help` and `-h` all print usage to stdout and exit 0 before the CLI loads puppeteer, reads `twd.config.json` or touches git. Until now `run --help` was an unknown token the parser dropped, so it **ran the entire suite**: minutes of wall clock and a browser nobody asked for, with nothing printed to say the flag was not understood (#34)
* feat(cli): usage is split per command. `run --help` lists every run flag, including `--update-snapshots` and `--ci`, which appeared in neither the old usage block nor the README, and says once that every value flag takes both `--flag value` and `--flag=value` (#34)
* feat(cli): an unknown `--flag` is refused before anything runs, with the closest known flag suggested — `twd-cli run: unknown option --tests` / `Did you mean --test?`. Both parsers used to drop any token they did not recognise, so a typo ran the whole suite with a filter you believed you had set (#34)
* fix(cli): an unknown command prints usage on **stderr** and exits 1. It used to print on stdout with exit 1, which a script cannot tell apart from a run's output (#34)
* note: **a `--flag` the CLI does not know now fails the command.** Anything passing a stray or misspelled flag to `twd-cli run` or `twd-cli merge` used to have it silently ignored; it now exits 1 with the flag named. Positional arguments are unaffected, and both composite actions pass only known flags

The behaviour change is the refusal, and it is the point rather than a side
effect: `--help` is only reliable if a flag the CLI forgets to route fails
loudly instead of running the suite. Check any hand-written workflow step that
passes flags to `twd-cli` before upgrading.

The action's `cli-version` default moves to 1.9.0. Nothing here needs a newer
`twd-js`.

## <small>1.8.1 (2026-09-18)</small>

* fix(changed-since): `--changed-since` finds the tests a branch added when the CLI runs below the repository root. `git diff --name-only` reports paths from the root while `git ls-files` reports them from cwd, and those paths are reused relative to cwd — as the pathspec of the diff that reads the added lines, and to read a file back. Below the root the pathspec doubled into `packages/web/packages/web/…`, matched nothing, and a branch that had just added tests reported none. `--relative` makes the two agree (#33)

In practice this was a monorepo bug: both composite actions take a `working-directory`, and pointing `record` at one package of a workspace commented "Nothing to record" on the very pull request that added the tests. From the repository root `--relative` is a no-op, so single-package setups are unchanged.

One behaviour note for callers below the root: the diff is now scoped to that directory, so a test changed in another package no longer counts.

## <small>1.8.0 (2026-09-09)</small>

* feat(record): several matched tests now produce **one clip per test**, each named after its own `suite > test` path, rather than a single `run.<ext>` holding every matched test back to back. A branch adds one journey test per acceptance criterion, so the artifact a reviewer wants is one clip per criterion: watch the one you doubt, skip the rest. Scrubbing a four-second splice of three tests to find the one you care about is the thing this replaces (#30)
* feat(record): `record.maxClips` bounds the split, default `20`, `0` disables it. Past the bound the run goes to one file and says so in a line. This is a human bound rather than a cost one — restarting a screencast on an open page measures about 250ms, so thirty clips is about seven seconds of overhead, not thirty browser launches — and what it protects is the reviewer who will not open thirty files (#30)
* feat(record): a single matched test, an explicit `record.filename`, and a run past `maxClips` all still produce one clip for the whole run. One name cannot address several clips, and one test already got a file named after itself (#30)
* feat(actions): the `record` action takes a `cli-version` input, pinned by default. Pinning the action to a SHA only fixes when and how the CLI is invoked; what a recording actually looks like is decided by the CLI, and the step ran a bare `npx twd-cli`. The result floated on whatever npm published last, so an unchanged repo could produce a different video
* fix(actions): the `record` action's artifact upload works on default inputs. It joined `working-directory` and the recording directory by hand, and both carry a dot segment by default, so it produced `././twd-artifacts` — a path `upload-artifact` refuses. Every upload failed on a configuration nobody had customised, and because the recording itself had already succeeded first, it read as a recording bug rather than a path bug
* fix(report): `run.json` carries a `recordings` array listing every clip. `recording` keeps its single-clip shape for external consumers and is `null` whenever the run split, so without this a sharded recorded run reported that no recording had happened at all (#30)
* fix(record): an encoder that dies now stops the recording instead of being retried per clip. Each stop is bounded at 30 seconds, so a systemic ffmpeg failure could otherwise cost `maxClips` times that. The remaining tests still run, unrecorded, and the run still fails (#30)
* note: **recorded filenames change for multi-test runs.** A run matching several tests used to write `run.<ext>`; it now writes one file per test, named from its path. Anything that globs `run.mp4` or expects exactly one file needs updating, and the `clip-count` output of the `record` action now reports the real number rather than always 1. `record.filename` pins a single name if you need the old shape back

The behaviour change is the filenames, and it is worth checking before you
upgrade a workflow that consumes the artifact by name. Everything downstream of
"there is a directory of clips" is unaffected: the action uploads the directory,
not a file, and its `clip-count` was already counting files on disk.

The two `actions` fixes matter to anyone who adopted the `record` action in
1.7.0, and they are independent of the feature. The upload was broken for every
caller who did not set `working-directory`, which is most of them, and the
unpinned `npx twd-cli` meant the action's SHA pin did not deliver the property
it was added for. Both are fixed here, and the action's `cli-version` now
defaults to this release.

Nothing here needs a newer `twd-js`. The pacing hook still wants 1.9.0 or newer
and the layout snapshot flags still want 1.10.0, unchanged from 1.7.0.

## <small>1.7.0 (2026-09-07)</small>

* feat(run): `--changed-since <ref>` runs only the tests the current branch added or changed, worked out from git. It replaces the diff-and-grep script every consumer was hand-rolling — 82 lines in `twd-vue-example`, plus a step to count the results and skip when empty, plus a bash loop building `--test` arguments (#25)
* feat(run): titles come from **added lines only**, in `*.twd.test.*` files, falling back to every title in a changed file when the diff moved no `it()` line at all. `it()` and `it.only()` are selected, `it.skip()` and `xit()` never are — a test that does not run cannot be recorded. Uncommitted and untracked test files count too
* feat(run): a branch that changed no tests prints one line and **exits 0**. An empty result is a normal CI outcome, not a failure, unlike `--test`, which is an assertion you typed and still exits 1 when it matches nothing. This is decided before the browser launches, so such a run needs no dev server at all
* fix(record): a dead ffmpeg no longer hangs the run. Puppeteer's `stop()` waits on a `close` event that has already fired when ffmpeg exited early, so the await never returned — it cost an entire CI job on a suite whose tests had all passed. The encoder's death is now detected from the recorder stream, the frame pipeline is aborted (which is what ends the endless `ffmpeg failed to write` output), and the stop is bounded (#24)
* fix(record): ffmpeg's own stderr is finally surfaced. Puppeteer routes it to a debug channel and nowhere else, so the only previous way to learn why an encode failed was to point `record.ffmpegPath` at a wrapper script that tees it (#24)
* fix(record): the pre-flight now checks what recording actually needs rather than that ffmpeg merely exists. `ffmpeg -h muxer=mp4` must list every movflag Puppeteer will pass. A version floor would be a moving target — the flags are Puppeteer's — and one written from a single measurement was already wrong on the second (#24)
* fix(record): mp4 output is converted to H.264 / `yuv420p` after the run, so it opens in QuickTime, Preview and every browser. The screencast produces VP9 with `pix_fmt=gbrp`, which is valid, decodable, and openable in neither — a successful recording that looks like a failure. Measured on a real capture it is also about a quarter of the size (#24)
* fix(record): `--record-pace 0` works. The parser guarded on `> 0`, so `0` was dropped and the run silently stayed at the 300ms default, while the same value in `twd.config.json` worked. The documentation was right and the parser was the odd one out (#27)
* fix(parse): a value starting with `--` is no longer consumed as a flag's value. `--test --record` used to take `--record` as the filter text and swallow the flag (#27)
* feat(record): the default recording viewport is `1280x1600`, up from `1280x720` (#26)
* feat(actions): a `record` composite action, sibling to `run`. It installs a known-good ffmpeg, records, and uploads the clips, so a consumer's whole recording workflow is one step. Workflow policy — the trigger, the PR comment, the dev server — stays with the caller, exactly as it does for `run` (#28)
* note: **recording mp4 now requires ffmpeg 8 or newer, and says so before the browser launches.** Puppeteer passes `-movflags hybrid_fragmented`, which arrived after ffmpeg 7: measured, 6.1.1 (ubuntu-24.04) no, 7.0.2 (the obvious static build) no, 8.1.2 yes. This is not a new limitation — those versions never produced a video — but it now fails in one actionable line instead of hanging the job. `webm` and `gif` pass no movflags and are unaffected
* note: **a failed recording now fails the run**, exit 1, even when every test passed. You asked for an artifact and did not get one; a silent pass sends the next person looking for a video that is not there. A 0-byte output stays a warning, since a suite that never repaints legitimately records nothing
* note: **behaviour change on recorded output.** Clips are taller and are now H.264 rather than VP9. The viewport decides what the video contains — Puppeteer captures exactly it, with no scrolling and no letterboxing — and at 720 a real recording cut the page above the list the tests asserted on. `record.viewport` still wins when you set it

Recording changed more in this release than anything else, and two of those
changes can turn a run red that was previously green: an ffmpeg older than 8 is
now rejected up front, and a recording that fails takes the run with it. Both
replace a silent failure — a hung job, or a clip that documented nothing — so
the fix is to install ffmpeg 8, not to look for a flag that restores the old
behaviour. There isn't one.

`--changed-since` is the part worth adopting even if you never record: it is a
filter, and `--record` is optional.

Nothing here needs a newer `twd-js`. The pacing hook still wants 1.9.0 or newer
and the layout snapshot flags still want 1.10.0, both unchanged from 1.6.0.

## <small>1.6.0 (2026-09-06)</small>

* feat(snapshots): `--update-snapshots` and `--ci` drive `twd.matchLayout` headlessly. `matchLayout` is off in the browser sidebar on purpose, because the sidebar resizes the page and a developer's window is an arbitrary size, so twd-cli is where a layout snapshot is actually decided
* feat(snapshots): the two flags stay separate the way Jest separates them, because they close two different holes. `--update-snapshots` rewrites references that already exist; `--ci` forbids *creating* one, so a brand new test cannot write its own baseline on the first CI run and pass forever without anyone noticing
* feat(snapshots): a run writes a self-contained `.twd/snapshot-report.html` with every failure capture embedded. In CI the machine that produced the PNGs is gone by the time anyone looks, so this is one file, one artifact, opened in any browser rather than a zip of loose images matched up by filename
* feat(snapshots): captures from earlier runs are cleared before each run. twd-js overwrites a capture on failure but never removes one when that snapshot later passes, so without the sweep a fixed layout keeps its old capture forever and the report shows a failure that no longer exists. Only `*.failed.png` is touched; the committed `.snap` references next to them are not
* feat(diagnostics): a failing test now reports which mock rules never fired, above the error message rather than below, because a twd-js failure message can carry a full accessible-roles dump that would bury it (#20)
* chore(deps): puppeteer 25.10.0 and a clean `npm audit` (#19)
* docs: list the sharding inputs in the action inputs table (#18)
* note: **behaviour change, and it is not opt-in.** `page.setViewport()` now runs on every run, not just when recording. A normal run used to inherit Puppeteer's implicit size. Layout snapshots are only reproducible if the viewport is fixed and explicit, and relying on the implicit default would mean a Puppeteer upgrade could change it and invalidate every committed reference at once, without a word. The default is `1280x800`, `viewport` in `twd.config.json` pins your own, and `record.viewport` still wins while recording
* note: the snapshot flags need **twd-js 1.10.0 or newer**. On an older version there is no `matchLayout` to drive and the flags do nothing

A normal release: `npm install twd-cli` gets it. The *layout snapshot feature* is
the part marked beta, and it needs `twd-js` 1.10.0 or newer to do anything at
all.

Unlike 1.5.0, this one does **not** come with a "no behaviour change unless you
opt in" guarantee. The viewport is now set explicitly on every run, so read that
note above even if you never touch a layout snapshot.

## <small>1.5.0 (2026-08-25)</small>

* feat(shard): `--shard <i>/<n>` runs one slice of the suite so a run can be split across parallel CI jobs. Each shard discovers the whole suite itself and takes every nth test, so the test count never has to be known in advance
* feat(shard): a sharded run writes `run.json` and `coverage.json` to `./.twd/run` (`--report-dir` to change it) — the first machine-readable output twd-cli has had
* feat(merge): `npx twd-cli merge <dir>` joins shard reports into one report covering test results, coverage and contract validation, prints a single summary with a per-shard breakdown, and owns the exit code
* feat(merge): a missing shard report is an error naming the gap, not a silently incomplete report. Shards also fingerprint the test list they discovered, so shards that saw different test sets refuse to merge
* chore(packaging): a `files` allowlist in package.json — the published package is now just `bin/`, `src/`, `README.md`, `CHANGELOG.md` and `LICENSE`. `tests/`, `test-example-app/`, `docs/` and the repo tooling were all being published and no longer are, taking the tarball from ~209 kB to ~33 kB (99 files to 25, ~850 kB to ~101 kB unpacked). Nothing that was importable before has moved
* note: **sharding ships as a beta feature.** It is strictly additive, so a run without `--shard` is unaffected, but which tests land in which shard is not yet a stable contract — a later release is likely to group by top-level `describe` so a suite always stays in one shard
* note: no behavior change without `--shard`. A plain run writes the same files, prints the same output, and exits the same way as 1.4.0

Sharding needs three things right in the workflow: `fail-fast: false` on the
matrix, `if: always()` on the shard's artifact upload, and
`if: ${{ !cancelled() }}` on the merge job. Each one breaks the run differently
if left out. See [docs/sharding.md](docs/sharding.md) for a runnable workflow.

A normal release: `npm install twd-cli` gets it. The *sharding feature* is the
part marked beta — everything else in this version is stable.

## <small>1.4.0 (2026-07-28)</small>

* feat(record): video recording for twd-cli runs (#13) ([94c21e0](https://github.com/BRIKEV/twd-cli/commit/94c21e0)), closes [#13](https://github.com/BRIKEV/twd-cli/issues/13)
* feat: `--record` captures the run to a video via Puppeteer's `page.screencast()`. `--record-dir`, `--record-speed` and a `record` block in `twd.config.json` cover output location, format, viewport, fps and framing
* feat: the TWD sidebar is hidden during capture and the html margins it sets are reset, so the frame is just your app
* feat: one clip per run, named after its content. A single recorded test gets a slug of its `"suite > test"` path, anything else gets `run.<ext>`
* feat(record): drive twd-js command pacing from --record-pace (#15) ([cd9d90c](https://github.com/BRIKEV/twd-cli/commit/cd9d90c)), closes [#15](https://github.com/BRIKEV/twd-cli/issues/15)
* feat: recorded runs are paced at 300ms by default, so `--record` alone produces something watchable. `--record-pace` changes it, `--record-pace 0` disables. Unlike `--record-speed` this costs no frame rate, because the run is paced rather than the video stretched
* fix(record): the last state a test reached is now captured. Chrome only emits a frame on repaint and Puppeteer holds each frame until the next arrives, so without `postRoll` the video ended one or two states early
* feat: add context7 configuration file with URL and public key ([6610302](https://github.com/BRIKEV/twd-cli/commit/6610302))

Recording requires **ffmpeg** on your `PATH`, or `record.ffmpegPath` set. Pacing
additionally requires `twd-js` 1.9.0 or newer; on an older version the run still
records, unpaced, with a warning.

A recorded run sets its own viewport and reflows the app to full width, and
pacing inserts real delays between actions, so a recorded run can pass or fail
differently from a normal one. Treat the video as a demo artifact and keep
running CI unrecorded.

## <small>1.3.1 (2026-07-21)</small>

* feat: fail-fast early bail + durable partial results (#12) ([9b963d2](https://github.com/BRIKEV/twd-cli/commit/9b963d2)), closes [#12](https://github.com/BRIKEV/twd-cli/issues/12)
* feat: `maxFailures` (default `10`) stops the run after that many total failures, prints the results gathered so far, and exits non-zero; set `0` to run every test
* feat: `chunkSize` (default `10`) — tests run in ordered chunks via `runByIds`, so a `protocolTimeout` or crash mid-run prints completed results instead of discarding the whole run
* note: `maxFailures` is on by default — runs now stop after 10 total failures; raise it or set `0` to restore run-everything behavior. Exit codes unchanged

## <small>1.3.0 (2026-07-08)</small>

* feat: AI-friendly run output and actionable error diagnostics (#10) ([0fc410a](https://github.com/BRIKEV/twd-cli/commit/0fc410a)), closes [#10](https://github.com/BRIKEV/twd-cli/issues/10)
* BREAKING (output only): the `Tests: N passed…` line and per-test tree are gone — update log-parsers; exit codes unchanged
* chore: drop `twd-js` dependency (no longer used)
* ci: publish GitHub prereleases under the npm `beta` dist-tag

## <small>1.2.0 (2026-06-26)</small>

* feat: add --test filter flag for targeted test runs (#9) ([795e76e](https://github.com/BRIKEV/twd-cli/commit/795e76e)), closes [#9](https://github.com/BRIKEV/twd-cli/issues/9)
* fix: regenerate lockfile on linux to sync @emnapi to 1.10.0 ([f6c2ced](https://github.com/BRIKEV/twd-cli/commit/f6c2ced))

## <small>1.1.15 (2026-06-06)</small>

* chore: update twd-js to 1.8.1
* chore: update puppeteer to 25.1.0
* chore: update vitest to 4.1.8

## <small>1.1.14 (2026-05-27)</small>

* feat: configurable protocolTimeout to avoid 180s suite aborts (#8) ([c03b054](https://github.com/BRIKEV/twd-cli/commit/c03b054)), closes [#8](https://github.com/BRIKEV/twd-cli/issues/8)

## <small>1.1.13 (2026-05-20)</small>

* feat: add Tests: summary line, Failed tests block, and MOCK prefix on contract lines (#7)

## <small>1.1.12 (2026-05-08)</small>

* chore: update twd-js to 1.8.0
* chore: update puppeteer to 24.43.0
* chore: update openapi-mock-validator to 0.3.0

## <small>1.1.11 (2026-05-04)</small>

* chore: update dependencies

## <small>1.1.10 (2026-04-21)</small>

* fix: forward mock Content-Type to contract validator (avoids false-positive `MISSING_SCHEMA` for binary mocks)

## <small>1.1.9 (2026-04-15)</small>

* chore: update twd-js to 1.7.1
* chore: update puppeteer to 24.41.0

## <small>1.1.8 (2026-04-15)</small>

* chore: update twd-js to 1.7.0

## <small>1.1.6 (2026-04-14)</small>

* chore: update twd-js to 1.6.6

## <small>1.1.5 (2026-04-08)</small>

* fix: mock overlap in contract validation (#4)

## <small>1.1.4 (2026-04-08)</small>

* chore: update dependencies
* chore: update openapi-mock-validator to 0.1.4

## <small>1.1.3 (2026-04-08)</small>

* chore: update dependencies
* chore: update openapi-mock-validator to 0.1.3

## 1.1.0 (2026-04-02)

* feat: contract validation — validate collected mocks against OpenAPI 3.0/3.1 specs
* feat: markdown contract report for CI/PR integration (`contractReportPath` config)
* feat: composite GitHub Action (`BRIKEV/twd-cli/.github/actions/run`) for simplified CI setup
* feat: comprehensive schema validation (string formats, number constraints, enum, array constraints, additionalProperties, nullable)
* fix: key collected mocks by alias so all mocks appear in the report
* perf: remove unnecessary `twd.visit()` from mock-only tests
* perf: reuse Ajv instance across validations (14x faster)
* ci: add E2E workflow with contract validation and PR reporting
* ci: pin action SHAs for supply chain security
* chore: update twd-js to 1.6.4
* docs: rewrite README with CI action usage and contract validation guide

## <small>1.0.20 (2026-03-16)</small>

* chore: update twd-js to 1.6.2

## <small>1.0.19 (2026-03-15)</small>

* feat: add configurable test retry mechanism (retryCount defaults to 2)
* feat: display retry summary after test results

## <small>1.0.18 (2026-03-06)</small>

* chore: update dependencies

## <small>1.0.17 (2026-03-02)</small>

* fix: include page URL in test failure error messages ([e355542](https://github.com/BRIKEV/twd-cli/commit/e355542))

## <small>1.0.16 (2026-02-11)</small>

* chore: update dependencies ([6713cf9](https://github.com/BRIKEV/twd-cli/commit/6713cf9))

## <small>1.0.14 (2026-02-10)</small>

* chore: update dependencies ([c2cde99](https://github.com/BRIKEV/twd-cli/commit/c2cde99))

## <small>1.0.14 (2026-02-08)</small>

* chore: update dependencies ([ac01cb6](https://github.com/BRIKEV/twd-cli/commit/ac01cb6))

## <small>1.0.13 (2026-02-04)</small>

* feat: update dependencies ([a40575c](https://github.com/BRIKEV/twd-cli/commit/53ec150))

## <small>1.0.12 (2026-01-29)</small>

* feat: update dependencies ([a40575c](https://github.com/BRIKEV/twd-cli/commit/a40575c))

## <small>1.0.11 (2026-01-13)</small>

* chore: update dependencies ([aece7d5](https://github.com/BRIKEV/twd-cli/commit/aece7d5))

## <small>1.0.10 (2026-01-11)</small>

* chore: update dependencies ([fdb6cc2](https://github.com/BRIKEV/twd-cli/commit/fdb6cc2))

## <small>1.0.9 (2025-12-29)</small>

* chore: update version to v1.0.9 ([9390790](https://github.com/BRIKEV/twd-cli/commit/9390790))

## <small>1.0.8 (2025-12-20)</small>

* chore: update dependencies ([9879cbb](https://github.com/BRIKEV/twd-cli/commit/9879cbb))

## <small>1.0.7 (2025-12-14)</small>

* feat: update twd version ([c3c8f65](https://github.com/BRIKEV/twd-cli/commit/c3c8f65))

## <small>1.0.5 (2025-12-03)</small>

* chore: update dependencies ([4cf3e77](https://github.com/BRIKEV/twd-cli/commit/4cf3e77))

## <small>1.0.4 (2025-11-26)</small>

* fix: better log errors ([25319ca](https://github.com/BRIKEV/twd-cli/commit/25319ca))

## <small>1.0.3 (2025-11-24)</small>

* fix: error selector ([1e081a6](https://github.com/BRIKEV/twd-cli/commit/1e081a6))

## <small>1.0.2 (2025-11-24)</small>

* feat: add basic cli feature ([23bde8c](https://github.com/BRIKEV/twd-cli/commit/23bde8c))
* feat: add basic testing for library contributing ([a041280](https://github.com/BRIKEV/twd-cli/commit/a041280))
* feat: add basic unit testing ([b0dba77](https://github.com/BRIKEV/twd-cli/commit/b0dba77))
* feat: add dependencies and package json ([bb3500f](https://github.com/BRIKEV/twd-cli/commit/bb3500f))
* feat: add example app ([011cd68](https://github.com/BRIKEV/twd-cli/commit/011cd68))
* feat: add example app with twd tests ([eb1130d](https://github.com/BRIKEV/twd-cli/commit/eb1130d))
* feat: remove ci workflow ([9b902f7](https://github.com/BRIKEV/twd-cli/commit/9b902f7))
* feat: restore previous command ([17afe99](https://github.com/BRIKEV/twd-cli/commit/17afe99))
* fix: deploy script ([2e14fed](https://github.com/BRIKEV/twd-cli/commit/2e14fed))
* fix: remove config variable ([0f4af94](https://github.com/BRIKEV/twd-cli/commit/0f4af94))
* fix: script process handling ([d5fb894](https://github.com/BRIKEV/twd-cli/commit/d5fb894))

## <small>1.0.1 (2025-11-24)</small>

* chore: update version to v1.0.1 ([038a51c](https://github.com/BRIKEV/twd-cli/commit/038a51c))
* fix: deploy script ([2e14fed](https://github.com/BRIKEV/twd-cli/commit/2e14fed))
* fix: remove config variable ([0f4af94](https://github.com/BRIKEV/twd-cli/commit/0f4af94))
* feat: add basic cli feature ([23bde8c](https://github.com/BRIKEV/twd-cli/commit/23bde8c))
* feat: add dependencies and package json ([bb3500f](https://github.com/BRIKEV/twd-cli/commit/bb3500f))
* feat: remove ci workflow ([9b902f7](https://github.com/BRIKEV/twd-cli/commit/9b902f7))
* ci: basic github action integration ([780a0df](https://github.com/BRIKEV/twd-cli/commit/780a0df))
* ci: comment integration ([c56b89c](https://github.com/BRIKEV/twd-cli/commit/c56b89c))
* Initial commit ([bc3eb91](https://github.com/BRIKEV/twd-cli/commit/bc3eb91))



