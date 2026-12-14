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
the chunks and marks where to look:

```
  Memory: ⚠ retained memory growing
    At start              40.1 MB
    Highest sampled       96.0 MB  (during "orders > order detail > shows lines")
    At end (after GC)     88.4 MB  +48.3 MB

    Retained after each chunk of tests (after GC), the largest rise is marked:
      tests 1-10     44.3 MB
      ...
      tests 61-70    54.2 MB
      tests 71-80    68.4 MB  <- largest rise
      ...
      tests 201-209  88.4 MB
      (4 of 21 chunks shown; every chunk is in memory.json)
```

- **Largest rise**: one chunk added clearly more than the others (at least
  four times the median rise). Its tests are the ones to look at.
- **Starts rising here**, on the first chunk: memory rises by about the same
  amount after every chunk, so the cause is shared by most tests, for example
  a hook every page uses.

Up to 6 chunks are listed in full. Longer lists show the first chunk, the
marked chunk and the one before it, and the last; `memory.json` keeps them all.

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
| `risingFromChunk` | The marked chunk, when growing |
| `growthPattern` | `jump` (one chunk stands out) or `steady`, when growing |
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
