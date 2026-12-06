# Warm-up

`"warmup": true` in `twd.config.json` loads the app's lazy screens before the tests start.

```json
{
  "url": "http://localhost:5173",
  "warmup": true
}
```

## When you need it

A dev server compiles a module the first time the browser asks for it. In an app with lazy
routes, the first test to visit a screen pays for compiling everything behind that screen. On a
laptop that is invisible. On a small CI runner it can take longer than the 3 seconds a test waits
for its first request, and then:

- the first test to visit each screen times out, or passes only on a retry;
- every other test takes a fraction of a second;
- the same suite passes every time on your machine.

That pattern is a cold dev server, not a flaky test. The per-test `durationMs` in `run.json`
shows it: compare the first test of each screen with the rest.

It gets worse with every Babel pass the dev server makes per module. React Compiler is one,
istanbul coverage is another, and the two together cost more than the sum.

## What it does

1. Waits for the app to load, as every run does.
2. Asks the dev server which modules are lazy (`<url>/__twd/lazy-entries`).
3. Imports each one in the page, one after another, and waits for it and everything it imports.
4. Asks again, because loading a lazy page reveals the lazy tabs inside it, and repeats until
   nothing new appears.
5. Reloads the page and runs the tests.

The reload is what keeps the run identical to one without a warm-up: no module is already
evaluated when the first test starts, and coverage counters are at zero. Only the dev server
keeps what it compiled. Coverage comes out the same with and without it.

Importing a module directly also reaches screens a route visit would not, such as a tab behind a
feature flag that is off.

## Nobody writes the list

The list comes from the `twd()` Vite plugin, which scans each module the dev server transforms
for dynamic `import()` calls. A route added tomorrow is warmed up tomorrow, with no config change.

That needs:

- **Vite**, with the `twd()` plugin from `twd-js/vite-plugin`.
- **A twd-js newer than 1.14.1.**

Without them the endpoint is not there. The run prints `Warm-up skipped` with the reason and
carries on as if `warmup` were off.

## What it costs

The warm-up compiles every lazy screen, including the ones no test visits, so the run takes
longer in total even though the tests take less. Measured on a synthetic app of about 2,850
modules, on a GitHub-hosted runner, median of five runs each:

| | No warm-up | Warm-up |
|---|---|---|
| Warm-up | – | 50 to 64s |
| Tests | 49.8s | 15.6 to 19.2s |
| First visits over 3s | 8 of 12 | 0 of 12 |

The time is reported on its own, so it is never read as slow tests:

```
  Duration: 29.5s
  App ready: 0.9s | Warm-up: 18.5s | Tests: 10.1s
```

`run.json` has it as `run.warmupMs`, next to `run.appReadyMs` and `run.testsMs`. A sharded run
warms up once per shard, and a merged report keeps the value per shard.

## An entry that fails to load

A module that throws when it is imported is listed and skipped:

```
Warm-up: 24 lazy entries in 2 rounds (18.5s)
  could not load /src/features/documents/presentation/preview/msg-preview.tsx: Cannot read properties of undefined (reading 'prototype')
```

The run continues. If a test needs that screen, the test will fail and say so.
