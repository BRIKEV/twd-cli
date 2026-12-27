// Help text, one block per command. Plain template strings on purpose: the
// spec rules out a formatting library, and these are read by people and by
// agents pasting `--help` output into a prompt, so wrapping is done by hand.
//
// Every flag in RUN_FLAGS / MERGE_FLAGS (src/parseArgs.js) has to appear in
// its command's block. tests/usage.test.js derives the expected set from those
// lists, so adding a flag to the parser without a help line fails the suite.

const HEADER = `twd-cli - Test runner for TWD tests

Options that take a value accept both \`--flag value\` and \`--flag=value\`.`;

export function globalUsage() {
  return `
${HEADER}

Usage:
  npx twd-cli run [options]        Run the TWD tests registered in the app
                                   served at the url in twd.config.json
  npx twd-cli merge <dir> [--out]  (beta) Merge shard reports from <dir> into
                                   one report, exit 1 if the run failed
  npx twd-cli report [<dir>]       Print a saved report as markdown, html or json
  npx twd-cli <command> --help     Every option for that command

Examples:
  npx twd-cli run
  npx twd-cli run --test "Login" --test "Signup"
  npx twd-cli run --record --changed-since origin/main
  npx twd-cli run --shard 2/4
  npx twd-cli merge .twd/shards
  npx twd-cli report --format markdown >> "$GITHUB_STEP_SUMMARY"

Create a twd.config.json file in your project root to customize settings.
`;
}

export function runUsage() {
  return `twd-cli run - run the TWD tests of the app at the url in twd.config.json

Usage: npx twd-cli run [options]

The dev server has to be running already, unless "webServer" in twd.config.json
says how to start it: { "command": "npm run dev" }.
Options that take a value accept both \`--flag value\` and \`--flag=value\`.

  --test "<name>"        Only tests whose "suite > test" path contains <name>. Repeatable
  --changed-since <ref>  Only tests added or changed since <ref>
  --repeat <n>           Run the selected tests <n> times and report the flaky ones
  --cpu-throttle <rate>  Slow the browser's CPU <rate> times (default 1)
  --memory               (beta) Report the app's JS heap across the run
  --shard <i>/<n>        (beta) Run slice i of n
  --report-dir <path>    Where to write the report (default ./.twd/report)
  --no-report            Skip the report and leave any existing one alone
  --update-snapshots     Rewrite existing layout references
  --ci                   Fail on a missing layout reference
  --record               Record the run to video (needs ffmpeg 8+)
  --record-dir <path>    Where to write recordings (default <report dir>/recordings)
  --record-speed <n>     Playback speed of the recording (0.5 for half speed)
  --record-pace <ms>     Slow the run while recording (default 300, 0 disables pacing)

Examples:
  npx twd-cli run
  npx twd-cli run --test "Login" --test "Signup"

Details: https://github.com/BRIKEV/twd-cli#readme`;
}

export function mergeUsage() {
  return `
${HEADER}

Usage:
  npx twd-cli merge <dir> [options]

(beta) Merges the shard reports found in <dir> into one report and exits 1 if
any shard recorded a failure. <dir> is the first positional argument.

Options:
  --out <path>           Where to write the merged report folder
                         (default ./.twd/report)

Examples:
  npx twd-cli merge .twd/shards
  npx twd-cli merge .twd/shards --out merged
`;
}

export function reportUsage() {
  return `
${HEADER}

Usage:
  npx twd-cli report [<dir|run.json>] [options]

Prints a saved run report to stdout. <dir> defaults to ./.twd/report. Exits 0
when it rendered, 1 when the report is missing or unreadable. The run's
verdict belongs to \`run\` and \`merge\`, not to this command.

Options:
  --format <f>           markdown (default), html or json

Examples:
  npx twd-cli report
  npx twd-cli report .twd/report --format markdown >> "$GITHUB_STEP_SUMMARY"
  npx twd-cli report --format html > report.html
`;
}
