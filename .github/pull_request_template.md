<!-- Keep it short: a reviewer should understand the PR in one minute. Delete these comments. -->

Closes #

## Why

<!-- The problem and who has it, in one to three sentences. -->

## What changed

<!-- One to four bullets about behavior, not a list of files. Mark breaking changes with **Breaking:**. -->

-

## Decisions

<!-- Only if a reviewer would ask "why like this?". Otherwise delete this section. -->

## How to test it

<!-- The command to run in test-example-app and the output that matters (before and after for a bug). If you did not run it, say so. -->

```bash
node ../bin/twd-cli.js run
```

## Checklist

- [ ] The issue has the `ready to develop` label or was opened by a maintainer
- [ ] I wrote the tests first and saw them fail
- [ ] `npm run test:ci` passes
- [ ] Without the new option, a run behaves as before
- [ ] Docs updated, or not needed
- [ ] The diff only contains what the issue asks for
- [ ] AI assistance: none / tool used: <!-- If you used one, it followed the `contributing` skill -->
