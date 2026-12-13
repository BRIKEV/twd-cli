# Memory report (beta)

`--memory` turns a normal test run into a memory check of your app. SPAs that
stay open for hours (dashboards, back offices) can keep listeners, timers,
subscriptions or caches alive after the screen that created them is gone. Your
tests already visit those screens, so twd-cli measures the JS heap while they
do.

```bash
npx twd-cli run --memory
```

Without the flag nothing changes and nothing extra runs.

## What it prints

The run-complete block gains a memory section:

```
  Memory: ✓ stable
    At start              10.1 MB
    Highest sampled       15.8 MB  (during "checkout > pay by card")
    At end (after GC)     12.9 MB  +2.8 MB
```

When the memory retained after each chunk of tests keeps going up, it lists
every chunk and marks where the rise started:

```
  Memory: ⚠ retained memory growing
    At start              12.0 MB
    Highest sampled       96.0 MB  (during "checkout > pay by card")
    At end (after GC)     58.0 MB  +46.0 MB

    Retained after each chunk of tests (after GC), it does not come back down:
      tests 1-10   13.0 MB
      tests 11-20  22.0 MB  <- starts rising here
      tests 21-30  35.0 MB
```

- **At start**: after a forced garbage collection, right before the first test.
  With `"warmup": true` it is taken after the warm-up.
- **Highest sampled**: the largest heap read at the start or end of a test, and
  the test running then. A spike inside a test that is freed before the test
  ends is not seen.
- **At end (after GC)**: what is still retained after the last chunk, and the
  difference from the start.

"Retained memory growing" is not proof of a leak. Caches (React Query, a store,
the router) keep memory on purpose. It tells you where to look.

## How the trend is judged

After every chunk of tests (`chunkSize`, 10 by default) twd-cli forces a
garbage collection and reads the heap. The run is reported as growing when:

- there are at least 3 chunks,
- the heap retained after the last chunk is at least 5 MB, or 25% of the first
  chunk's value if that is larger, above the first chunk, and
- it went up in at least two thirds of the steps between chunks.

The first chunk is the reference, not the start, because it includes loading
the code of the first screens. These thresholds are provisional.

## memory.json

The report folder gains `memory.json`, meant for scripts and AI agents:

| Field | Meaning |
|---|---|
| `outcome` | `completed`, or `interrupted` when the run crashed |
| `verdict` | `stable`, `growing`, `insufficient-data` or `unavailable` |
| `baseline`, `final`, `retainedDelta` | Bytes, all read after a forced GC |
| `highestSampled` | `{ bytes, test, atMs }`, `atMs` counted from the baseline |
| `risingFromChunk` | The chunk where the rise started, when growing |
| `chunks[]` | `{ index, from, to, tests, retainedBytes }` per chunk |
| `perTest[]` | `{ test, startBytes, endBytes }`, no GC between them |

Every number comes from `performance.memory.usedJSHeapSize`, with Chrome
launched with `--enable-precise-memory-info`.

## Limits

- Cannot be combined with `--repeat` or with recording (`--record` or
  `"record": { "enabled": true }`).
- Under `--shard` each shard writes its own `memory.json`; `merge` does not
  combine them.
- With `--no-report` the block is still printed, but no `memory.json` is written.
- Chromium only, like the rest of twd-cli.
