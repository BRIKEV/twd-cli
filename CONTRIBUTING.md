# Contributing to twd-cli

> **Using an AI agent?** It must follow the [`contributing` skill](.claude/skills/contributing/SKILL.md): run `/contributing <issue number>` in Claude Code. See [AI-generated contributions](#ai-generated-contributions).

Thanks for your interest in twd-cli, the headless runner for [TWD](https://twd.dev) tests. Contributions of any kind are welcome.

The sidebar, the assertions, the mocks and the test runner live in [BRIKEV/twd](https://github.com/BRIKEV/twd). This repo is the CLI that runs those tests with Puppeteer, its reports and its GitHub Actions.

## Before you start

Start from a GitHub issue. An issue can be worked on if it has the `ready to develop` label or if a maintainer opened it (unless it is labeled `refinement`). Anyone can [open an issue](https://github.com/BRIKEV/twd-cli/issues/new/choose): once it is agreed, a maintainer adds the label and it is free to take. Look for `good first issue` if you're new to the project.

## Setup

CI runs on Node 24.

```bash
git clone https://github.com/YOUR_USERNAME/twd-cli.git
cd twd-cli
npm ci
npm run test:ci
```

Work on a branch, never on `main`: `git checkout -b feat/my-feature`, or `fix/`, `docs/` or `chore/`.

## Tests

Write the tests first and see them fail before you write the code. Then make them pass by changing the code, never the test.

```bash
npm test                                    # watch mode
npx vitest --run tests/contracts.test.js    # one file
npm run test:ci                             # everything, with coverage
```

Tests mock Puppeteer and the file system. None of them may need a real browser, a dev server or ffmpeg.

## Run the CLI for real

`test-example-app/` is a small React app with TWD tests, used to try the local CLI.

```bash
# once, from the repo root
npx puppeteer browsers install chrome
cd test-example-app
npm ci
npx twd-js init public --save

# terminal 1, in test-example-app
npm run dev

# terminal 2, in test-example-app
node ../bin/twd-cli.js run
```

The CLI opens `http://localhost:5173`, so check that no other app is using that port. CI runs the same app on every PR, whole and in two shards.

## Pull requests

- **A short description**: fill in the [template](.github/pull_request_template.md) with the issue, why the change is needed, what changed and how to test it. A reviewer should understand the PR in one minute.
- **Tests are required**: features and fixes without tests will not be reviewed.
- **Only what the issue asks for**: no unrelated refactors, formatting or dependency changes. Leave the version and `CHANGELOG.md` to the release.
- **Do not break existing pipelines**: flags, config keys, exit codes, `run.json` and the action inputs are public. New options are off by default.
- **Docs**: a new flag or config key needs its entry in `README.md` and in `src/usage.js`. Keep it short and in one place.
- PRs are squashed, so the title follows [Conventional Commits](https://www.conventionalcommits.org): `fix(contracts): match path-only base URLs`.

## AI-generated contributions

AI tools are welcome, with these rules:

1. **Use the `contributing` skill**: it is required for every AI-assisted contribution, docs and chores included. In Claude Code, run `/contributing <issue number>`. With any other agent, tell it to follow [`.claude/skills/contributing/SKILL.md`](.claude/skills/contributing/SKILL.md) (agents that read [AGENTS.md](AGENTS.md) are sent there). It guides the work from the issue to the PR.
2. **Issue-first**: no code before the issue is approved, as described in [Before you start](#before-you-start).
3. **Say what was checked**: the PR lists what was run and what was not.
4. **Transparency**: mention the tool you used in the PR checklist.

Not using AI? The skill is a plain Markdown file and its phases are the ones we expect from any PR, so it is worth a read too.

## License

By contributing, you agree that your work is published under the [license of this repository](LICENSE).
