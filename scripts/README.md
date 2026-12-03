# Local performance experiments

Run commands from the repository root after installing workspace dependencies.

The measurements below are from the standalone performance branch before it was
merged with the static icon loader. To reproduce them, use a checkout or
worktree at `2f0d2a2` and install the dependencies from that commit. The
benchmark comparisons replace selected source files and assume the source
layout at that commit.

## Package resolution and sprite URLs

```sh
node scripts/benchmark-import-filter.mjs --prepare 11aa513 --resolution-cache
node scripts/benchmark-sprite-hooks.mjs resolution-cache 15
node scripts/benchmark-import-filter.mjs 15 --resolution-cache

node scripts/benchmark-import-filter.mjs --prepare 11aa513 --chunk-replacement
node scripts/benchmark-sprite-hooks.mjs chunk-replacement 15
node scripts/benchmark-import-filter.mjs 15 --chunk-replacement
```

Each comparison replaces one source file in the baseline snapshot and uses the
same dependencies for both variants. Per-pair samples are saved in
`profiles.local/resolution-cache` and `profiles.local/chunk-replacement`.

On Windows with Node 24.22.1, Vite 8.3.7, and Rolldown 1.2.18, the hook
benchmarks measured 15 alternating pairs after three warmup pairs. Each pair
sample is the mean of 10 sprite renders or 40 URL replacements. The table shows
the median of those sample means. The benchmarks verify output equality.

| Hook workload | Before (ms) | After (ms) | Time change | Pairs won |
| --- | ---: | ---: | ---: | ---: |
| Sprite render, 200 React Icons with warm modules | 4.471 | 3.472 | −22.3% | 15/15 |
| URL replacement, one reference in a 225 KiB chunk | 0.0224 | 0.0138 | −38.3% | 14/15 |
| URL replacement, 1,000 references in a synthetic chunk | 0.3872 | 0.0527 | −86.4% | 15/15 |

Fresh-process full builds passed the SVG, JavaScript, and sourcemap equivalence
checks. With 15 alternating pairs per workload, neither candidate consistently
changed total build time.

| Change | Full-build workload | Before (ms) | After (ms) | Pairs won |
| --- | --- | ---: | ---: | ---: |
| Package resolution cache | Mixed-library demo | 445.3 | 428.4 | 7/15 |
| Package resolution cache | Demo with hidden sourcemaps | 417.3 | 416.7 | 7/15 |
| Package resolution cache | 300-icon control | 322.5 | 328.0 | 7/15 |
| Native URL replacement | Mixed-library demo | 384.1 | 379.8 | 7/15 |
| Native URL replacement | Demo with hidden sourcemaps | 412.2 | 419.7 | 6/15 |
| Native URL replacement | 300-icon control | 330.9 | 329.0 | 8/15 |

## MUI and Griffel loading

```sh
node scripts/benchmark-import-filter.mjs --prepare 4d2352e --styling-bundle
node scripts/benchmark-import-filter.mjs 15 --styling-bundle
```

The example uses `4d2352e`, the last commit before these experiments. Any ref
before the styling-loader change can serve as the baseline. The benchmark
compares the current renderer, sprite builder, and Vite plugin with those three
files from the baseline. Both runs use the same dependencies and other source
files, including the Remix Icon improvement. Snapshots and results are saved
under `profiles.local/styling-loading`.

In Vite 8 builds using compatible MUI and Fluent SVG modules together, the
renderer creates one in-memory bundle containing the requested component
exports. Vite's bundled Rolldown removes unused styling exports before Node
executes the components. The Fluent module uses its sibling ESM entry so its
Griffel imports can be tree-shaken. React and MUI's configurable class-name
generator remain shared with the renderer.

The generated CommonJS executes in a disposable `node:vm` function scope.
No generated modules are added to Node's permanent module cache during watch
rebuilds, and no runtime files or persistent cache are written. Libraries still
render their own SVG and styling attributes. Explicit import overrides retain
native loading. Unsupported graphs or extra emitted assets fall back to native
imports. No additional dependency or Rolldown version override is required.

Bundling setup is not worthwhile for either library alone. The loader is only
created when both built-in sources are collected, and bundling only runs when
both eligible module families reach the batch. The benchmark includes separate
MUI-only and Fluent-only projects plus the existing 300-icon control, alongside
the mixed demo, demo with sourcemaps, and a 20-icon mixed styling fixture.

To generate separate call traces after preparing the snapshots:

```sh
node scripts/profile-build.mjs demo --sourcemap --variant before --styling-bundle
node scripts/profile-build.mjs demo --sourcemap --variant after --styling-bundle
node scripts/analyze-node-trace.mjs profiles.local/styling-loading/trace-before
node scripts/analyze-node-trace.mjs profiles.local/styling-loading/trace-after
```

The smaller initial import experiment is also reproducible with
`node scripts/experiment-styling-bundle.mjs 3`; add `--mui` or `--fluent` to
measure either library alone. This experiment uses ESM evaluation; the retained
implementation uses a disposable CommonJS scope and shares MUI's mutable state.

### Styling-loader measurements

Windows, Node 24.22.1, Vite 8.3.7, Rolldown 1.2.18, MUI icons/material 9.4.0,
Fluent icons 2.0.343. Medians of 15 alternating fresh-process pairs, after one
discarded pair per workload. Every sample passed canonical SVG, JavaScript, and
sourcemap equivalence checks.

| Workload | Before (ms) | After (ms) | Change in time | Peak RSS before/after (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Mixed-library demo | 324.3 | 257.0 | -20.7% | 165.7 / 177.4 |
| Demo with hidden sourcemaps | 352.7 | 283.9 | -19.5% | 198.5 / 207.8 |
| 20 mixed MUI/Fluent icons | 258.9 | 182.6 | -29.5% | 145.3 / 165.3 |
| 200 mixed MUI/Fluent icons | 349.5 | 212.1 | -39.3% | 178.5 / 183.4 |
| 300-icon control, no MUI/Fluent | 211.8 | 212.1 | +0.1% | 151.3 / 151.6 |
| MUI-only control | 227.6 | 228.6 | +0.5% | 144.5 / 144.5 |
| Fluent-only control | 153.1 | 153.7 | +0.4% | 119.3 / 119.4 |

The candidate won all 15 pairs on every mixed styling workload. The controls
stayed within 0.5%; their loader is disabled. The tradeoff is roughly 5–20 MiB
extra peak RSS on the optimized workloads. Timing includes the internal bundle
build and execution. No persistent cache is warmed for the candidate.

The 200-icon stress case is run separately, without overwriting the six-workload
results:

```sh
node scripts/benchmark-import-filter.mjs 15 --styling-bundle --large
```

Preparation selects 100 MUI modules and 100 distinct Fluent atom modules from
the installed versions. The run verifies 200 symbols and saves every sample in
`profiles.local/styling-loading/large-results.json`.

Separate call traces show Node runtime scripts compiled dropping from 423 to 81.
MUI/Griffel runtime scripts are replaced by the generated scope, except the two
shared MUI class-name generator modules. The bundler still traverses dependency
sources; this count measures Node execution, not total files read. Instrumented
sprite-hook wall time fell from 324.3 to 218.1 ms in this trace pair; these are
single profiled observations, not the uninstrumented benchmark medians.

Validation: 321 tests, TypeScript, lint/format checks, package build, and normal
Vite demo build. Tests force the optimized path when comparing real libraries,
including a configured MUI class-name generator. Additional tests cover native
fallback, explicit overrides, repeated requests, discarded assets, disposable
module state, content hashes, sourcemaps, multiple outputs, and fresh source data
across builds. The packaged demo emits the same sprite and JavaScript hashes.

## Icon module loading

```sh
node scripts/benchmark-import-filter.mjs --prepare 4d2352e --module-loading
node scripts/benchmark-import-filter.mjs 15 --module-loading
```

Preparation generates a fixed 300-icon fixture and two plugin snapshots. The
snapshots use identical current source and dependencies except `icon-resolvers.ts`,
which comes from the baseline ref for the before variant. Use a ref from before
the Remix Icon loading change. Results, source hashes, and bundle hashes are saved to
`profiles.local/module-loading/results.json`.

The candidate lets Remix Icon 4.9.0 and newer resolve their published ESM entry,
instead of forcing the 2.4 MB UMD `index.js` entry. Components are still imported
and rendered with React. Tests check geometry and root attributes against UMD
rendering. Older versions, other libraries, and explicit import overrides retain
their existing resolution behavior.

Isolate Remix Icon's import cost with:

```sh
node scripts/benchmark-remix-import.mjs 20
```

React and its server renderer load before the timer, matching the plugin. This
times only the icon-module import in fresh processes; rendering and SVG equality
checks happen afterward. Results are in
`profiles.local/module-loading/remix-import-results.json`.

## Results

Windows, Node 24.22.1, Vite 8.3.7, Rolldown 1.2.18, Remix Icon 4.9.0. Median
milliseconds; 20 alternating pairs for isolated imports and 15 for full builds.

| Workload | Before | After | Change in time |
| --- | ---: | ---: | ---: |
| Remix Icon import only | 64.8 | 42.2 | -34.8% |
| Mixed-library demo | 733.2 | 654.6 | -10.7% |
| Demo with hidden sourcemaps | 753.9 | 751.4 | -0.3% |
| 300-icon control, no Remix Icon | 456.6 | 434.9 | -4.8% |

Full-build timings varied substantially. The control changed despite having no
Remix Icon imports, so do not attribute every full-build difference to this fix.
The isolated import result provides clearer evidence of the reduced loading
cost. The demo candidate won 13 of 15 pairs; the sourcemap candidate won 11.
All full-build SVG, JavaScript, and sourcemap equivalence checks passed.

Separate instrumented traces show the large UMD evaluation frame disappearing
(39.5 ms self time before). Sampled module-loading/compilation time fell from
464.5 to 412.6 ms; these are single instrumented observations, not benchmark
averages. MUI and Griffel dependency loading remain substantial costs.

Validation: 308 tests, TypeScript, lint/format checks, package build, and the normal
Vite demo build passed. The emitted demo sprite and JavaScript hashes match the
previous renderer output.

## Benchmark protocol

Each scenario gets one discarded warmup pair and 15 measured pairs in alternating
order, with a fresh Node process per build. Timings include Vite configuration,
transforms, minification, and sprite generation; they exclude process startup,
static tool imports, verification, and disk writes. Timed builds have no profiler
or hook instrumentation. Filesystem caches are warm.

Checks compare every generated SVG symbol, JavaScript output, and source map.
Symbol order is canonicalized and sprite URLs are normalized because parallel
collection can change ordering and the content-derived sprite filename.

The mixed-library demo covers all supported icon libraries. The 300-icon control
uses 100 Lucide, 100 React Icons Font Awesome, and 100 React Icons Material icons
in thirty modules with three uses per icon. It also checks each expected symbol
ID. It has no Remix Icon imports, so it serves as a control for this change.

The AST geometry extraction experiment was removed. Two loading experiments were
also discarded: choosing MUI's CommonJS export loaded nearly the same dependency
graph and increased memory, while module preloading improved the 300-icon case
but regressed the mixed-library demo. Their local results are archived as
`profiles.local/module-loading/mui-cjs-results.json` and `preload-results.json`.

## Import keyword filter

```sh
node scripts/benchmark-import-filter.mjs --prepare 4d2352e
node scripts/benchmark-import-filter.mjs 15
```

This uses the same workloads and protocol, changing only `fast-filter.ts`.
Results are saved to `profiles.local/import-filter/results.json`.

## Node call traces

Build the package, then run:

```sh
node scripts/profile-build.mjs demo --sourcemap
node scripts/analyze-node-trace.mjs profiles.local/demo-maps
node scripts/profile-build.mjs perf
node scripts/analyze-node-trace.mjs profiles.local/perf
```

To trace the prepared module-loading snapshots separately from the timed runs:

```sh
node scripts/profile-build.mjs demo --sourcemap --variant before
node scripts/profile-build.mjs demo --sourcemap --variant after
node scripts/analyze-node-trace.mjs profiles.local/module-loading/trace-before
node scripts/analyze-node-trace.mjs profiles.local/module-loading/trace-after
```

These produce CPU profiles, Node trace events, hook timings, loaded-module
inventories, and a `call-trace.json` suitable for Chrome tracing or Perfetto.
Profiles include instrumentation overhead and are separate from timed runs.
