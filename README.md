# twd-cli

CI/CD runner for [TWD (Test while developing)](https://brikev.github.io/twd/). It executes your in-browser TWD tests in a headless environment. Puppeteer is only used to open the page; all tests run inside the real browser context against real DOM.

- [Installation](#installation)
- [Usage](#usage): running tests, filtering, CPU throttling, configuration
- [Run report](#run-report): the `.twd/report/` folder every run writes
- [Recording](#recording): capture a run to video, paced so it is watchable
- [Contract Validation](#contract-validation): check your mocks against OpenAPI specs
- [CI/CD Integration](#cicd-integration): GitHub Action and custom setups
- [Beta features](#beta-features): sharding and layout snapshots
- [How It Works](#how-it-works)
- [Requirements](#requirements)
- [Contributing](#contributing)

## Installation

```bash
npm install twd-cli
```

Or use directly with npx:

```bash
npx twd-cli run
```

## Usage

### Basic Usage

Run tests with default configuration:

```bash
npx twd-cli run
```

### Getting help

```bash
npx twd-cli --help          # the commands
npx twd-cli run --help      # every run option
npx twd-cli report --help   # render a saved report
```

Help prints and exits `0` without launching a browser or reading your config.
A flag the CLI does not know is refused before anything runs, with the closest
match suggested, so a typo cannot quietly run the whole suite:

```
$ npx twd-cli run --tests "Login"
twd-cli run: unknown option --tests

Did you mean --test?
Run `twd-cli run --help` to see every option.
```

### Filtering tests

Run only a subset of tests with the repeatable `--test` flag. Matching is
**case-insensitive** and matches a **substring** of each test's full
`"Suite > test name"` path:

```bash
# Run every test whose name contains "shows error"
npx twd-cli run --test "shows error"

# Because matching uses the full "suite > test" path, passing a describe
# name runs every test inside that describe block:
npx twd-cli run --test "Login"

# Multiple --test flags are combined with OR (a test runs if it matches any):
npx twd-cli run --test "Login" --test "Signup"
```

Notes:

- If no test matches any filter, the run exits with code `1` and prints
  `No tests matched filter(s): …`, so a typo won't silently look like a pass.
- Code coverage collection is skipped while a `--test` filter is active, since a
  filtered run is a partial (debug) run.

### Running only what this branch changed

`--changed-since <ref>` works out which tests the current branch added or
changed and runs only those. It replaces the "diff, grep for `it()` titles,
build a `--test` loop" script that every consumer was writing:

```bash
npx twd-cli run --changed-since origin/main

# Most useful with --record: a reviewer watches what the PR built,
# not the whole suite.
npx twd-cli run --record --changed-since origin/main
```

How the set is worked out:

1. `git merge-base <ref> HEAD` for the base, falling back to `<ref>` itself,
   because a branch is not always a descendant of wherever the base has moved to.
2. `it()` titles on lines the branch **added**, in `*.twd.test.*` files only.
   The tests that already lived in the same file are noise, and pacing makes
   them expensive to record.
3. If the diff added no `it()` at all, every title in the changed files:
   a body can change without its title line moving, and recording nothing
   would be worse than recording a little too much.

`it()` and `it.only()` are selected; `it.skip()`, `it.todo()` and `xit()` never
are, since a test that does not run cannot be recorded. Uncommitted and
untracked test files count too, so the test you just wrote is picked up without
committing first.

Notes:

- **A branch that changed no tests prints one line and exits `0`.** An empty
  result is a normal CI outcome, not a failure, unlike `--test`, which is an
  assertion you typed and still exits `1` when it matches nothing. This is
  decided before the browser launches, so such a run needs no dev server at all.
- **It unions with `--test`** rather than overriding it, so you can add one
  extra test to a branch's own.
- **The base branch has to be in the clone.** `actions/checkout` defaults to
  `fetch-depth: 1`, which fetches no history; set `fetch-depth: 0`. The error
  says so if you forget.
- It is a filter, not a recording feature. `--record` is optional.

### Reproducing CI-only timing flakes

A test that passes locally and fails on a slow CI runner is often a race a fast
CPU always wins. `--cpu-throttle <rate>` slows the browser's CPU down that many
times so the race can lose on your machine too:

```bash
npx twd-cli run --cpu-throttle 6 --test "checkout flow"
```

See [docs/cpu-throttling.md](docs/cpu-throttling.md) for the config key, what a
throttled run prints, and how to hunt a flake reliably.

### Responsive tests (viewports)

When your app declares named viewports in twd-js and tags tests with them
(see [Responsive Testing](https://twd.dev/responsive-testing)), `twd-cli run`
covers every viewport in one run, with no extra config:

```
Running 58 test(s) across 2 viewport(s)
  desktop 1280x800: 56 test(s)
  mobile 767x800: 2 test(s)
```

- The run starts at `viewport` (1280x800 by default) with the tests that match
  that width, then resizes the page for each remaining viewport and runs its
  tests. **Each test runs once**, and the page is never reloaded.
- A viewport's size comes from its range in the app: `maxWidth`, otherwise
  `minWidth`, with the height of `viewport`. Set exact sizes with
  `viewportSizes`:

  ```json
  { "viewportSizes": { "mobile": { "width": 390, "height": 844 } } }
  ```

  A size outside the app's range stops the run with an error before that
  viewport's tests start.
- Failures name their viewport (`× Header > opens the menu [mobile]`), and
  `run.json` records it on each test and the passes under `run.viewports`.
- A test tagged with a viewport the app never declared is reported as skipped,
  with a warning listing it. It does not fail the run.
- Recording and `--repeat` run at one size. Recording reports the other
  viewports' tests as skipped; `--repeat` leaves them out.

Apps that declare no viewports, or use a twd-js without them, run exactly as
before.

### Configuration

Create a `twd.config.json` file in your project root:

```json
{
  "url": "http://localhost:5173",
  "timeout": 10000,
  "navigationTimeout": 30000,
  "warmup": false,
  "coverage": true,
  "coverageDir": "./coverage",
  "nycOutputDir": "./.nyc_output",
  "headless": true,
  "puppeteerArgs": ["--no-sandbox", "--disable-setuid-sandbox"],
  "retryCount": 2,
  "protocolTimeout": 300000,
  "maxFailures": 10,
  "chunkSize": 10
}
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `url` | string | `"http://localhost:5173"` | The URL of your development server |
| `webServer` | object | none | How to start the dev server when `url` does not answer, e.g. `{ "command": "npm run dev" }`. See [Starting the dev server](#starting-the-dev-server) |
| `timeout` | number | `10000` | How long to wait, in ms, for the TWD sidebar to appear once the page has loaded |
| `navigationTimeout` | number | `30000` | Upper limit in ms for the page load itself, and for each reload under `--repeat`. It is a ceiling, not a wait: a page that loads in 2s still takes 2s. Raise it (e.g. `90000`) when a cold dev server on a slow CI runner needs longer; `0` means no timeout |
| `warmup` | boolean | `false` | Load the app's lazy screens before the tests, so a cold dev server compiles them then and not during the first test that visits each one. Needs the `twd()` Vite plugin from twd-js 1.15.0 or newer. See [docs/warmup.md](docs/warmup.md) |
| `coverage` | boolean | `true` | Enable/disable code coverage collection |
| `coverageDir` | string | `"./coverage"` | Directory to store coverage reports |
| `nycOutputDir` | string | `"./.nyc_output"` | Directory for NYC output |
| `headless` | boolean | `true` | Run browser in headless mode |
| `puppeteerArgs` | string[] | `["--no-sandbox", "--disable-setuid-sandbox"]` | Additional Puppeteer launch arguments |
| `retryCount` | number | `2` | Number of attempts per test before reporting failure. Set to `1` to disable retries |
| `protocolTimeout` | number | `300000` | Puppeteer CDP `protocolTimeout` in ms (5 min). Tests run in chunks via `runByIds`, so this bounds a **single chunk's browser call** (not the entire run). Raise it (e.g. `600000`) for slow CI or if individual chunks hang; `0` means no timeout. Defaults above Puppeteer's implicit 180000ms ceiling |
| `maxFailures` | number | `10` | Stop the run once this many tests have failed in total; the CLI prints the results gathered so far and exits non-zero. Set `0` to disable and always run every test |
| `chunkSize` | number | `10` | How many tests run per browser call. Smaller values make the failure limit and timeouts more granular (less work lost if one chunk hangs); larger values reduce overhead. `0` runs everything in one call |
| `cpuThrottle` | number | `1` | How many times slower the browser's CPU runs, e.g. `4`, to reproduce timing flakes a slow CI runner shows. `1` is full speed and below `1` is refused. `--cpu-throttle` overrides it. See [CPU throttling](docs/cpu-throttling.md) |
| `contracts` | array | none | OpenAPI contract validation specs (see [Contract Validation](#contract-validation)) |
| `contractReportPath` | string | none | Path to write a markdown report for CI/PR integration |
| `viewport` | object | `{ "width": 1280, "height": 800 }` | Browser viewport for every run. Layout snapshots are only reproducible when this is fixed and explicit. While recording, `record.viewport` wins |
| `viewportSizes` | object | none | Exact sizes for the app's named viewports, e.g. `{ "mobile": { "width": 390, "height": 844 } }`. Without it each viewport runs at the edge of its range. See [Responsive tests](#responsive-tests-viewports) |
| `snapshotDir` | string | `"__twd_snapshots__"` | Where layout snapshot references and failure captures live. Must match the `dir` given to the `twdSnapshot` Vite plugin. See [layout snapshots](docs/layout-snapshots.md) |
| `record` | object | see below | Video recording settings (see [Recording](#recording)) |
| `report` | object | `{ "dir": ".twd/report", "formats": ["html", "markdown"] }` | Run report folder and views; `false` disables it |

**Partial Results on Timeout or Crash:** Tests run in chunks (controlled by `chunkSize`), so on a `protocolTimeout` or unexpected crash mid-run, results from completed chunks are printed instead of being lost entirely.

## Run report

Every `npx twd-cli run` writes a report folder, `.twd/report/` by default:

```
.twd/report/
  run.json       # machine-readable result
  index.html     # open in a browser: results, failures, recordings, layout snapshots
  summary.md     # for PRs, GitHub Step Summaries, and CI logs
  recordings/    # video clips, when --record is set
  snapshots/     # layout snapshot captures, for a run with a failure
```

The last line of a run points at it:

```
  Report: .twd/report/index.html
```

An AI agent or script should read `run.json` rather than parse console output:
`outcome` (`"passed"`, `"failed"`, or `"interrupted"`), `summary` (pass/fail/skip
counts), and `tests[].error` for what broke.

The run duration is split in two, so a slow dev server is not read as slow
tests. The console prints it under `Duration`, and `summary.md` and `index.html`
show the same two numbers:

```
  Duration: 41.7s
  App ready: 20.3s | Tests: 21.4s
```

`App ready` is the time from the first navigation until the TWD sidebar
appeared, and `Tests` is the rest. In `run.json` they are `run.appReadyMs` and
`run.testsMs`, next to `run.durationMs`. A merged sharded report keeps the first
per shard, under `shards[].appReadyMs`, and shows only the total duration. Under
`--repeat` it includes every reload.

When [`webServer`](#starting-the-dev-server) started the server, its start time
has its own line, because it happens before `Duration` begins:

```
  Dev server start: 8.2s (not in Duration)
  Duration: 41.7s
```

It is `run.webServerMs` in `run.json` (per shard in a merged report). Moving the
start into `twd-cli run` makes that CI step longer by about this much, and
removes it from the step that did it before.

Each test row in `run.json` also has `durationMs`, the time that test took with
its hooks and every attempt, and `index.html` shows it in the all-tests list.
Compare it between a local run and CI, or between a test run alone and in the
full suite, to find the tests that slow down. Skipped tests have no duration,
and neither do the rows of a `--repeat` run.

Print a saved report to stdout, useful for a CI job summary:

```bash
npx twd-cli report --format markdown >> "$GITHUB_STEP_SUMMARY"
```

`--format` accepts `markdown` (default), `html`, or `json`.

### Configuring the report

```json
{
  "report": {
    "dir": ".twd/report",
    "formats": ["html", "markdown"]
  }
}
```

Set `"report": false` to disable it entirely. Flags override the config for a
single run:

```bash
npx twd-cli run --report-dir ./ci-report   # write it elsewhere
npx twd-cli run --no-report                # skip it for this run
```

Add `.twd/` to your project's `.gitignore`. The folder is rewritten on every run.
With `--no-report`, any previous report stays in place.

## Recording

Record a run to a video file, for a PR attachment, a docs clip, or a demo:

```bash
npx twd-cli run --record --test "checkout flow"
```

Requires **ffmpeg 8 or newer** on your `PATH`, or `record.ffmpegPath` set. Older builds are checked and rejected before the browser launches, with the reason. See [Requirements](#requirements).

Runs are **paced at 300ms by default**, so `--record` on its own produces something watchable rather than a one second blur. Pacing slows the run itself rather than stretching the video, so unlike `--record-speed` it costs no frame rate. It needs `twd-js` 1.9.0 or newer; on an older version the run still records, unpaced, with a warning.

```bash
npx twd-cli run --record --record-pace 500 --test "checkout flow"   # slower
npx twd-cli run --record --record-pace 0 --test "checkout flow"     # no pacing
```

When several tests match, each one is recorded to its own clip, named after its
`suite > test` path. A reviewer watches the criterion they doubt instead of
scrubbing a single file for it.

One clip for the whole run is still what you get from a single matched test, from
`record.filename` (one name cannot address several clips), and from more matched
tests than `record.maxClips` (default 20, set 0 to disable). The run says which
of those applied.

`--test` matches a substring of the full `"suite > test"` path, so one filter can match several tests; re-running overwrites existing clips.

mp4 recordings are converted to H.264 / `yuv420p` once the run ends, so they open in QuickTime, Preview and every browser, and land at roughly a quarter of the size. If your ffmpeg has no `libx264` the original is kept and you get a warning; that file is VP9 and plays only in Chrome or VLC.

The recording viewport is **1280x1600** by default, deliberately taller than a screen. Puppeteer captures exactly the viewport, with no scrolling and no letterboxing, so anything below the fold is simply absent from the video and nothing in the run says so. A short default silently cropped the very content the tests asserted on. Set `record.viewport` if your app is shorter and you would rather not record empty space.

**A recorded run is a demo artifact, not a substitute for a CI run.** It sets its own viewport (1280x1600, versus the 1280x800 a normal run uses), reflows the app to full width, and pacing inserts real delays that can mask race conditions. Run CI unrecorded and record separately.

### Recording Options

Flags: `--record`, `--record-dir <path>`, `--record-speed <n>`, `--record-pace <ms>`. Everything else lives under `record` in `twd.config.json`.

The directory, speed and pace flags only configure the recording. To start
recording, use `--record` or set `"record": { "enabled": true }` in `twd.config.json`.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | boolean | `false` | Turn recording on. Same as `--record` |
| `dir` | string | `<report dir>/recordings` | Where the video is written |
| `filename` | string \| null | `null` | Explicit name. When `null`, derived from the recorded tests. Setting it also records the whole run to one clip, since one name cannot address several |
| `maxClips` | number | `20` | Most clips one run splits into. Past it the whole run goes to a single file. `0` disables the bound |
| `format` | string | `"mp4"` | `"mp4"` (converted to H.264 after the run), `"webm"` or `"gif"` |
| `viewport` | object | `1280x1600` | Applied only when recording. `width` and `height` set the video dimensions. Tall on purpose: what is below the fold is not in the video. Keep both even: the H.264 conversion needs it |
| `fps` | number | `30` | Capture frame rate |
| `speed` | number | `1` | Post-hoc playback speed. Costs frame rate, prefer `pace` |
| `pace` | number | `300` | Milliseconds held after each command. `0` disables |
| `preRoll` | number | `0` | Milliseconds held on the opening state |
| `postRoll` | number | `500` | Milliseconds held on the final state. Without it the last thing your test did never appears in the video |
| `hideSidebar` | boolean | `true` | Hide the TWD sidebar so the frame is just your app |
| `ffmpegPath` | string | `"ffmpeg"` | Path to the binary if it is not on your `PATH` |

Full explanations, including why `postRoll` is on by default and the measured frame rate cost of `speed`, are in the [Recording Runs](https://brikev.github.io/twd/recording) docs.

## How It Works

**Important**: Puppeteer is **not** used as a testing framework here. It simply provides a headless browser to load your application, the same way a user would open Chrome. Once the page loads, all test execution happens inside the real browser context through the [TWD runner](https://brikev.github.io/twd/). Your tests interact with real DOM, real components, and real browser APIs. Puppeteer just opens the door and gets out of the way.

**Contract Validation**: Mock overlaps are automatically handled: if multiple tests or calls use the same alias but with different HTTP methods/URLs/statuses, all are validated separately (no silent drops).

1. Launches a headless browser via Puppeteer (the only thing Puppeteer does)
2. Navigates to your dev server URL
3. Waits for the app and TWD sidebar to be ready
4. TWD's in-browser test runner executes all tests against the real DOM
5. Collects and reports test results
6. Validates collected mocks against OpenAPI contracts (if configured)
7. Optionally collects code coverage data
8. Exits with appropriate code (0 for success, 1 for failures)

## CI/CD Integration

### Starting the dev server

Add `webServer` to `twd.config.json` and `twd-cli run` starts the dev server itself, so the same command works in CI, on your machine and for an AI agent:

```json
{
  "url": "http://localhost:5173",
  "webServer": { "command": "npm run dev" }
}
```

If `url` already answers, that server is used and left running. Otherwise `command` is started, and stopped when the run ends, also on failure or Ctrl+C.

| Key | Default | Description |
|-----|---------|-------------|
| `command` | required | Shell command that starts the server, run in the current directory. Binaries in `node_modules/.bin` are found, as in an npm script. It has to keep running, not go to the background |
| `timeout` | `60000` | How long to wait, in ms, for `url` to answer |

If the command stops early or `url` never answers, the run exits 1 and prints the last lines of the server's output. With Vite, add `--strictPort` so a busy port is an error instead of a move to another port.

The command gets the environment of `twd-cli run`. If CI used to start the server with a script that sets variables, such as `VITE_COVERAGE=true`, set them on the test step or coverage can change without an error.

The workflows below rely on this key. Without it, start the server in a step before the tests.

### Using the GitHub Action (recommended)

The easiest way to run TWD tests in CI. Handles Puppeteer caching, Chrome installation, and optional contract report posting in a single step:

```yaml
name: TWD Tests

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

permissions:
  pull-requests: write  # only needed if using contract-report

jobs:
  test:
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v5

      - uses: actions/setup-node@v5
        with:
          node-version: 24
          cache: npm

      - name: Install dependencies
        run: npm ci

      - name: Install mock service worker
        run: npx twd-js init public --save

      - name: Run TWD tests
        uses: BRIKEV/twd-cli/.github/actions/run@main
        with:
          contract-report: 'true'
```

#### Action Inputs

| Input | Default | Description |
|-------|---------|-------------|
| `working-directory` | `.` | Directory where `twd.config.json` lives |
| `contract-report` | `false` | Post contract validation summary as a PR comment |
| `shard` | (empty) | Run one shard of the suite, as `<index>/<total>` (e.g. `2/4`). Leave empty to run everything in one job. Beta, see [docs/sharding.md](docs/sharding.md) |
| `report-dir` | (empty) | Where the run report folder is written. Empty uses `report.dir` from `twd.config.json`, or `.twd/report` if that isn't set either |
| `upload-report` | `true` | Upload the report folder as an artifact named `twd-report` (`twd-report-<index>` for a shard) |

#### With code coverage

The action runs in the same job, so coverage data is available for subsequent steps:

```yaml
      - name: Run TWD tests
        uses: BRIKEV/twd-cli/.github/actions/run@main

      - name: Display coverage
        run: npm run collect:coverage:text
```

### Recording a PR's tests (the `record` action)

The sibling of the `run` action, for clips rather than results. It installs a
known-good ffmpeg, records, and uploads the result:

```yaml
- uses: BRIKEV/twd-cli/.github/actions/record@main
  with:
    changed-since: ${{ github.event.pull_request.base.sha }}
```

`changed-since` is what keeps the clip watchable: it records only the tests the
branch touched, rather than the whole suite. See
[Running only what this branch changed](#running-only-what-this-branch-changed).

#### Record action inputs

| Input | Default | Description |
|-------|---------|-------------|
| `working-directory` | `.` | Directory where `twd.config.json` lives |
| `changed-since` | (empty) | A ref. Records only the tests changed since it. Needs `fetch-depth: 0` on checkout. Mutually exclusive with `tests` |
| `tests` | (empty) | Newline-separated test titles, one `--test` each. Mutually exclusive with `changed-since` |
| `pace` | (empty) | Passed to `--record-pace`. Empty uses the CLI default of 300; `0` disables pacing |
| `install-ffmpeg` | `true` | Install ffmpeg 8.x. Set `false` to use whatever is on `PATH` |
| `upload-artifact` | `true` | Upload the clips as an artifact |
| `artifact-name` | `twd-recording` | Name of the artifact |
| `retention-days` | `14` | How long to keep it |

#### Record action outputs

| Output | Description |
|--------|-------------|
| `clip-count` | Number of clips written. One per test when several tests match, one for the whole run when they do not (a single test, an explicit record.filename, or more tests than record.maxClips). **`0` is a valid, non-failing result**: a branch that changed no tests has nothing to record |
| `dir` | Where the clips are, for a caller that wants to do its own upload |
| `artifact-url` | URL of the artifact, when the action uploaded it |

#### Why it installs ffmpeg

Because the distro build is not good enough, and finding that out the hard way is
expensive. Puppeteer's screencast passes `-movflags hybrid_fragmented`, which
arrived after ffmpeg 7, and `apt-get install ffmpeg` on `ubuntu-24.04` gets you
6.1.1, which rejects it. The action installs an 8.1.x build whose `gpl` variant
also carries `libx264`, which the H.264 conversion needs. Set
`install-ffmpeg: false` if you manage your own; `twd-cli` checks the binary can
actually do the job before it launches a browser either way.

Only Linux runners get the bundled build. On macOS or Windows the step warns and
skips, so install ffmpeg 8+ yourself there.

#### Reference workflow

Recording is triggered by a label here, but that part is policy: record every PR
to `main` if you prefer. The trigger and the PR comment stay in your workflow, and
[`webServer`](#starting-the-dev-server) starts the app:

```yaml
name: Record a PR's tests
on:
  pull_request:
    types: [labeled]

jobs:
  record:
    if: github.event.label.name == 'record'
    runs-on: ubuntu-latest
    timeout-minutes: 15          # a hung recording must not cost the whole job
    permissions: { contents: read, pull-requests: write }
    steps:
      - uses: actions/checkout@v5
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0         # --changed-since needs history
      - uses: actions/setup-node@v5
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - uses: BRIKEV/twd-cli/.github/actions/record@main
        id: rec
        continue-on-error: true  # a clip is optional; the PR it describes is not
        with:
          changed-since: ${{ github.event.pull_request.base.sha }}
      - if: steps.rec.outputs.clip-count != '0'
        run: gh pr comment "$PR" --body "${{ steps.rec.outputs.clip-count }} clip(s): ${{ steps.rec.outputs.artifact-url }}"
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
```

The `timeout-minutes` and `continue-on-error` are belt, not workaround. A
recording is always optional; the pull request it describes is not.

### Custom setup (without the action)

If you prefer full control, set up each step manually. Puppeteer 24+ no longer auto-downloads Chrome, so you need to install it explicitly:

```yaml
jobs:
  test:
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v5

      - uses: actions/setup-node@v5
        with:
          node-version: 24
          cache: npm

      - name: Install dependencies
        run: npm ci

      - name: Install mock service worker
        run: npx twd-js init public --save

      - name: Cache Puppeteer browsers
        uses: actions/cache@v4
        with:
          path: ~/.cache/puppeteer
          key: ${{ runner.os }}-puppeteer-${{ hashFiles('package-lock.json') }}
          restore-keys: |
            ${{ runner.os }}-puppeteer-

      - name: Install Chrome for Puppeteer
        run: npx puppeteer browsers install chrome

      - name: Run TWD tests
        run: npx twd-cli run

      - name: Display coverage
        run: npm run collect:coverage:text
```

## Contract Validation

Validate your test mocks against OpenAPI specs to catch drift between your mocks and the real API. When a mock response doesn't match the spec, you'll see errors like:

```
Source: ./contracts/users-3.0.json   ERROR

  ✓ GET /users (200) — mock "getUsers" — in "UserList > should display all users"
  ✗ GET /users/{userId} (200) — mock "getUserBadAddress" — in "UserDetails > should fetch user details"
    → response.address.city: missing required property
    → response.address.country: missing required property

  ⚠ GET /users/{userId} (404) — mock "getUserNotFound" 2nd time — in "UserDetails > should show not found"
    Status 404 not documented for GET /users/{userId}
```

### Setup

1. Add your OpenAPI specs to the project (JSON format, 3.0 or 3.1):

```
contracts/
  users-3.0.json
  posts-3.1.json
```

2. Configure contracts in `twd.config.json`:

```json
{
  "url": "http://localhost:5173",
  "contracts": [
    {
      "source": "./contracts/users-3.0.json",
      "baseUrl": "/api",
      "mode": "error",
      "strict": true
    },
    {
      "source": "./contracts/posts-3.1.json",
      "baseUrl": "/api",
      "mode": "warn",
      "strict": true
    }
  ]
}
```

`contractReportPath` is **deprecated** and will be removed. Contract results
now appear in the [run report](#run-report)'s `summary.md` automatically.

### Contract Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `source` | string | none | Path to the OpenAPI spec file (JSON) |
| `baseUrl` | string | `"/"` | Base URL prefix to strip when matching mock URLs to spec paths |
| `mode` | `"error"` \| `"warn"` | `"warn"` | `error` fails the test run, `warn` reports but doesn't fail |
| `strict` | boolean | `true` | When true, rejects unexpected properties not defined in the spec |

### Supported Schema Validations

The validator checks all standard OpenAPI/JSON Schema constraints:

- **Types**: `string`, `number`, `integer`, `boolean`, `array`, `object`
- **String**: `minLength`, `maxLength`, `pattern`, `format` (date, date-time, email, uuid, uri, hostname, ipv4, ipv6)
- **Number/Integer**: `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`
- **Array**: `minItems`, `maxItems`, `uniqueItems`
- **Object**: `required`, `additionalProperties`
- **Composition**: `oneOf`, `anyOf`, `allOf`
- **Enum**: validates against allowed values
- **Nullable**: supports both OpenAPI 3.0 (`nullable: true`) and 3.1 (`type: ["string", "null"]`)

### PR Reports

When `contractReportPath` is set and you use the action with `contract-report: 'true'`, a summary table is posted as a PR comment:

| Spec | Passed | Failed | Warnings | Mode |
|------|--------|--------|----------|------|
| `users-3.0.json` | 2 | 3 | 1 | `error` |
| `posts-3.1.json` | 2 | 2 | 0 | `warn` |

Failed validations are included in a collapsible details section with a link to the full CI log.

## Beta features

These work, but their behaviour may still change between minor versions.

- **[Sharding across CI jobs](docs/sharding.md)**: split a long run across parallel jobs and merge the reports back into one.
- **[Layout snapshots](docs/layout-snapshots.md)**: fail a test when the page geometry moves, with `--update-snapshots` and `--ci`.
- **[Memory report](docs/memory.md)**: `--memory` reports how much JS heap the app retains as the suite runs, and flags retained memory that keeps growing.

## Requirements

- Node.js >= 20.19.x
- A development server with TWD tests, already running or started by [`webServer`](#starting-the-dev-server)
- ffmpeg **8 or newer**, only for `--record`. Install with `brew install ffmpeg`
  (macOS), `sudo apt-get install ffmpeg` (Linux), or `winget install ffmpeg`
  (Windows). Set `record.ffmpegPath` if it is not on your `PATH`.

  The version matters, and "not the distro build" is not enough. Puppeteer's
  screencast passes `-movflags hybrid_fragmented`, which arrived after ffmpeg 7:

  | ffmpeg | works |
  |---|---|
  | 6.1.1 (Ubuntu 24.04) | no |
  | 7.0.2 (johnvansickle static) | no |
  | 8.1.2 | yes |

  On Ubuntu CI runners, install a build of 8.x rather than the packaged one.
  `twd-cli` probes the capability, not the version number, so a future ffmpeg
  that drops the flag is caught too.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](https://github.com/BRIKEV/twd-cli/blob/main/CONTRIBUTING.md) first; if you use an AI agent, it must follow the `/contributing` skill described there.
