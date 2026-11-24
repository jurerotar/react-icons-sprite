import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { prepareBenchmarkFixture } from './prepare-benchmark-fixture.mjs';
import { prepareStylingFixtures } from './prepare-styling-fixture.mjs';

// node scripts/benchmark-import-filter.mjs --prepare <baseline-ref>
// node scripts/benchmark-import-filter.mjs [sample-count]
// --prepare generates the fixed 300-icon workload in profiles.local/perf-project.
// Select the source files to replace in the baseline snapshot.
const comparisons = [
  {
    flag: '--styling-bundle',
    name: 'styling-loading',
    files: [
      'sprite/render-icon.ts',
      'sprite/build-sprite.ts',
      'vite/plugin.ts',
    ],
  },
  {
    flag: '--module-loading',
    name: 'module-loading',
    files: ['packs/icon-resolvers.ts'],
  },
  {
    flag: '--resolution-cache',
    name: 'resolution-cache',
    files: ['sprite/render-icon.ts'],
  },
  {
    flag: '--chunk-replacement',
    name: 'chunk-replacement',
    files: ['vite/plugin.ts'],
  },
].filter(({ flag }) => process.argv.includes(flag));
assert.ok(comparisons.length <= 1, 'Choose one comparison');
const [comparison] = comparisons;
const stylingBundle = comparison?.flag === '--styling-bundle';
const large = process.argv.includes('--large');
const directory = `profiles.local/${comparison?.name ?? 'import-filter'}`;
const sourceFiles = (comparison?.files ?? ['transform/fast-filter.ts']).map(
  (file) => `packages/react-icons-sprite/src/${file}`,
);
const variants = ['before', 'after'];
const scenarios = [
  { name: 'demo', root: 'apps/vite-demo', sourcemap: false },
  { name: 'demo-maps', root: 'apps/vite-demo', sourcemap: 'hidden' },
  { name: '300-icons', root: 'profiles.local/perf-project', sourcemap: false },
  ...(stylingBundle
    ? [
        {
          name: 'mixed-styles',
          root: 'profiles.local/mixed-styles',
          sourcemap: false,
          expectedSymbols: 20,
        },
        {
          name: 'mui-only',
          root: 'profiles.local/mui-only',
          sourcemap: false,
          expectedSymbols: 10,
        },
        {
          name: 'fluent-only',
          root: 'profiles.local/fluent-only',
          sourcemap: false,
          expectedSymbols: 10,
        },
      ]
    : []),
  ...(stylingBundle && large
    ? [
        {
          name: 'large-styles',
          root: 'profiles.local/large-styles',
          sourcemap: false,
          expectedSymbols: 200,
        },
      ]
    : []),
];
const hash = (value) => createHash('sha256').update(value).digest('hex');
const mode = process.argv[2];

if (mode === '--prepare') {
  const ref = process.argv[3];
  assert.ok(ref && !ref.startsWith('--'), 'Specify a baseline Git ref');
  const baselineCommit = execFileSync('git', ['rev-parse', ref], {
    encoding: 'utf8',
  }).trim();
  const after = Object.fromEntries(
    sourceFiles.map((file) => [file, readFileSync(file, 'utf8')]),
  );
  const before = Object.fromEntries(
    sourceFiles.map((file) => [
      file,
      execFileSync('git', ['show', `${baselineCommit}:${file}`], {
        encoding: 'utf8',
      }),
    ]),
  );
  if (!comparison) {
    assert.ok(
      before[sourceFiles[0]].includes("code.includes('import')"),
      'Choose a ref before the keyword filter change',
    );
  }
  assert.notDeepEqual(before, after, 'Choose a ref before the selected change');
  prepareBenchmarkFixture();
  if (stylingBundle) {
    prepareStylingFixtures();
  }
  const { build } = await import('tsdown');
  const sources = { before, after };
  for (const variant of variants) {
    mkdirSync(`${directory}/${variant}`, { recursive: true });
    writeFileSync(
      `${directory}/${variant}/sources.json`,
      JSON.stringify(sources[variant], null, 2),
    );
    await build({
      config: false,
      entry: { plugin: 'packages/react-icons-sprite/src/vite/plugin.ts' },
      outDir: `${directory}/${variant}`,
      format: 'esm',
      target: 'esnext',
      clean: false,
      dts: false,
      deps: {
        neverBundle: [
          'react',
          'react-dom',
          'react-dom/server',
          'vite',
          'oxc-parser',
          'magic-string',
          /^semver(?:\/|$)/,
        ],
      },
      plugins: [
        {
          name: 'benchmark-import-filter-variant',
          transform(_code, id) {
            const file = sourceFiles.find((file) =>
              id.replaceAll('\\', '/').endsWith(`/${file}`),
            );
            return file ? sources[variant][file] : null;
          },
        },
      ],
    });
  }
  writeFileSync(
    `${directory}/metadata.json`,
    `${JSON.stringify(
      {
        baselineCommit,
        sourceFiles,
        variantSourceHashes: Object.fromEntries(
          variants.map((variant) => [
            variant,
            Object.fromEntries(
              sourceFiles.map((file) => [file, hash(sources[variant][file])]),
            ),
          ]),
        ),
        bundleHashes: Object.fromEntries(
          variants.map((variant) => [
            variant,
            hash(readFileSync(`${directory}/${variant}/plugin.mjs`)),
          ]),
        ),
      },
      null,
      2,
    )}\n`,
  );
} else if (mode === '--worker') {
  const [variant, name] = process.argv.slice(3);
  const scenario = scenarios.find((item) => item.name === name);
  assert.ok(variants.includes(variant) && scenario);
  assert.equal(process.env.NODE_ENV, 'production');
  const { build } = await import('vite');
  const react = (await import('@vitejs/plugin-react')).default;
  const { reactIconsSprite } = await import(
    pathToFileURL(path.resolve(`${directory}/${variant}/plugin.mjs`))
  );
  const root = path.resolve(scenario.root);
  const start = performance.now();
  const result = await build({
    configFile: false,
    root,
    logLevel: 'silent',
    mode: 'production',
    plugins: [
      ...(name.startsWith('demo') ? [react()] : []),
      reactIconsSprite(),
    ],
    build: {
      write: false,
      minify: true,
      sourcemap: scenario.sourcemap,
      reportCompressedSize: false,
      rolldownOptions: {
        output: {
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name].js',
        },
      },
    },
  });
  const totalMs = performance.now() - start;
  assert.ok(!Array.isArray(result) && result?.output);
  const sprites = result.output.filter(
    (item) => item.type === 'asset' && item.fileName.endsWith('.svg'),
  );
  const chunks = result.output.filter((item) => item.type === 'chunk');
  assert.equal(sprites.length, 1);
  const sprite = sprites[0];
  const symbols = [
    ...String(sprite.source).matchAll(/<symbol\b[\s\S]*?<\/symbol>/g),
  ].map((match) => match[0]);
  assert.ok(symbols.length > 0);
  if (scenario.expectedSymbols) {
    assert.equal(symbols.length, scenario.expectedSymbols);
  }
  if (name === '300-icons') {
    assert.equal(symbols.length, 300);
    const icons = JSON.parse(
      readFileSync(path.join(root, 'icons.json'), 'utf8'),
    );
    for (const { pack, name: icon } of icons) {
      const id = `ri-${pack.replace(/^@/, '').replaceAll('/', '-')}-${icon}`;
      assert.ok(
        symbols.some((symbol) => symbol.startsWith(`<symbol id="${id}"`)),
      );
    }
  }
  assert.ok(chunks.some((item) => item.code.includes(sprite.fileName)));
  assert.ok(
    chunks.every((item) => !item.code.includes('__SPRITE_URL_PLACEHOLDER__')),
  );
  const codeHash = createHash('sha256');
  const mapHash = createHash('sha256');
  for (const item of [...result.output].sort((a, b) =>
    a.fileName.localeCompare(b.fileName),
  )) {
    if (item === sprite) {
      continue;
    }
    const content = item.type === 'chunk' ? item.code : String(item.source);
    const normalized = content.replaceAll(sprite.fileName, 'SPRITE.svg');
    (item.fileName.endsWith('.map') ? mapHash : codeHash)
      .update(item.fileName)
      .update(normalized);
  }
  process.stdout.write(
    `${JSON.stringify({
      variant,
      scenario: name,
      totalMs,
      symbols: symbols.length,
      codeHash: codeHash.digest('hex'),
      mapHash: mapHash.digest('hex'),
      spriteHash: hash(symbols.toSorted().join('')),
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
    })}\n`,
  );
} else {
  const runs = Number(mode ?? 15);
  assert.ok(Number.isInteger(runs) && runs > 0);
  const records = [];
  const summaries = [];
  const median = (values) => {
    const sorted = values.toSorted((a, b) => a - b);
    return (
      (sorted[Math.floor((sorted.length - 1) / 2)] +
        sorted[Math.ceil((sorted.length - 1) / 2)]) /
      2
    );
  };
  for (const scenario of large
    ? scenarios.filter((item) => item.name === 'large-styles')
    : scenarios) {
    for (let round = -1; round < runs; round++) {
      for (const variant of round % 2 === 0
        ? variants
        : variants.toReversed()) {
        const child = spawnSync(
          process.execPath,
          [
            process.argv[1],
            '--worker',
            variant,
            scenario.name,
            ...(comparison ? [comparison.flag] : []),
            ...(large ? ['--large'] : []),
          ],
          {
            encoding: 'utf8',
            maxBuffer: 4 * 1024 * 1024,
            env: { ...process.env, NODE_ENV: 'production' },
          },
        );
        assert.equal(child.status, 0, child.stderr || child.stdout);
        if (round >= 0) {
          records.push({ round, ...JSON.parse(child.stdout) });
        }
      }
    }
    const rows = records.filter((row) => row.scenario === scenario.name);
    for (const field of ['codeHash', 'mapHash', 'spriteHash']) {
      assert.equal(
        new Set(rows.map((row) => row[field])).size,
        1,
        `${field} differs for ${scenario.name}`,
      );
    }
    for (const variant of variants) {
      const selected = rows.filter((row) => row.variant === variant);
      const summary = {
        scenario: scenario.name,
        variant,
        runs,
        totalMs: median(selected.map((row) => row.totalMs)),
        minMs: Math.min(...selected.map((row) => row.totalMs)),
        maxMs: Math.max(...selected.map((row) => row.totalMs)),
        peakRssBytes: median(selected.map((row) => row.peakRssBytes)),
      };
      summaries.push(summary);
      process.stdout.write(`${JSON.stringify(summary)}\n`);
    }
    const baseline = summaries.find(
      (row) => row.scenario === scenario.name && row.variant === 'before',
    );
    const candidate = summaries.find(
      (row) => row.scenario === scenario.name && row.variant === 'after',
    );
    candidate.fasterPercent = (1 - candidate.totalMs / baseline.totalMs) * 100;
    candidate.pairedWins = rows
      .filter((row) => row.variant === 'after')
      .filter(
        (row) =>
          row.totalMs <
          rows.find(
            (before) =>
              before.variant === 'before' && before.round === row.round,
          ).totalMs,
      ).length;
  }
  const version = (name) =>
    JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8'))
      .version;
  writeFileSync(
    `${directory}/${large ? 'large-results' : 'results'}.json`,
    `${JSON.stringify(
      {
        ...JSON.parse(readFileSync(`${directory}/metadata.json`, 'utf8')),
        node: process.version,
        cpu: cpus()[0].model,
        vite: version('vite'),
        rolldown: version('rolldown'),
        runs,
        method: `Identical current-branch source/dependencies except ${sourceFiles.join(', ')}. Alternating fresh-process A/B builds, one discarded pair per scenario. Production selected before imports. Timed builds have no tracing, profiling, or hook instrumentation. Build() includes configuration, transformations, minification, and sprite generation; excludes process startup, static tool imports, output checks, and disk writes. Canonical output checks sort SVG symbols and normalize the sprite URL to allow parallel symbol ordering; source maps must also match.`,
        summaries,
        records,
      },
      null,
      2,
    )}\n`,
  );
}
