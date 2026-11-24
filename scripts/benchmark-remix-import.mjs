import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Isolate the module-loading cost seen in the trace; full builds are separate.
const runs = Number(process.argv[2] ?? 20);
assert.ok(Number.isInteger(runs) && runs > 0);
const worker = `
  import { performance } from 'node:perf_hooks';
  import { createElement } from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  const start = performance.now();
  const icons = await import(process.argv[1]);
  const importMs = performance.now() - start;
  const icon = icons.RiAlarmFill ?? icons.default.RiAlarmFill;
  const svg = renderToStaticMarkup(createElement(icon));
  process.stdout.write(JSON.stringify({importMs, svg}));
`;
const variants = ['umd', 'esm'];
const records = [];
for (let round = -1; round < runs; round++) {
  for (const variant of round % 2 === 0 ? variants : variants.toReversed()) {
    const url = pathToFileURL(
      path.resolve(
        'node_modules/@remixicon/react',
        variant === 'umd' ? 'index.js' : 'index.mjs',
      ),
    ).href;
    const child = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', worker, url],
      {
        encoding: 'utf8',
        env: { ...process.env, NODE_ENV: 'production' },
      },
    );
    assert.equal(child.status, 0, child.stderr || child.stdout);
    if (round >= 0) {
      records.push({ round, variant, ...JSON.parse(child.stdout) });
    }
  }
}
assert.equal(new Set(records.map((row) => row.svg)).size, 1);
const summaries = variants.map((variant) => {
  const values = records
    .filter((row) => row.variant === variant)
    .map((row) => row.importMs)
    .toSorted((a, b) => a - b);
  return {
    variant,
    medianMs:
      (values[Math.floor((values.length - 1) / 2)] +
        values[Math.ceil((values.length - 1) / 2)]) /
      2,
    minMs: values[0],
    maxMs: values.at(-1),
  };
});
const directory = 'profiles.local/module-loading';
mkdirSync(directory, { recursive: true });
writeFileSync(
  `${directory}/remix-import-results.json`,
  `${JSON.stringify(
    {
      node: process.version,
      remixVersion: JSON.parse(
        readFileSync('node_modules/@remixicon/react/package.json', 'utf8'),
      ).version,
      runs,
      method:
        'Alternating fresh-process imports, one discarded warmup pair. React and its server renderer are loaded before the timer, matching the plugin. Timing covers only the icon module import; SVG rendering and verification happen afterward. No profiling or tracing.',
      summaries,
      records,
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`${JSON.stringify(summaries, null, 2)}\n`);
