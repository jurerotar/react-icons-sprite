import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const directory = 'profiles.local/styling-bundle';
mkdirSync(directory, { recursive: true });
const mode = process.argv[2];
const target = process.argv.includes('--mui')
  ? 'mui'
  : process.argv.includes('--fluent')
    ? 'fluent'
    : 'both';
if (mode === '--worker') {
  const variant = process.argv[3];
  const { build } = await import('vite');
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const start = performance.now();
  let icons;
  let bundleMs = 0;
  let codeBytes = 0;
  if (variant === 'bundled') {
    const entry = path.resolve(directory, 'virtual-entry.mjs');
    const source = [
      ...(target !== 'fluent'
        ? [
            `export {default as Mui} from ${JSON.stringify(path.resolve('node_modules/@mui/icons-material/Alarm.mjs'))};`,
          ]
        : []),
      ...(target !== 'mui'
        ? [
            `export {Add24Regular as Fluent} from ${JSON.stringify(path.resolve('node_modules/@fluentui/react-icons/lib/atoms/svg/add.js'))};`,
          ]
        : []),
    ].join('\n');
    const result = await build({
      configFile: false,
      root: process.cwd(),
      logLevel: 'silent',
      ssr: { noExternal: true },
      plugins: [
        {
          name: 'experiment-icons',
          resolveId: (id) => (id === entry ? id : null),
          load: (id) => (id === entry ? source : null),
        },
      ],
      build: {
        ssr: true,
        write: false,
        minify: false,
        reportCompressedSize: false,
        rolldownOptions: {
          input: entry,
          external: (id) => /^react(?:\/|$)/.test(id),
          output: {
            format: 'es',
            inlineDynamicImports: true,
            paths: (id) => import.meta.resolve(id),
          },
        },
      },
    });
    bundleMs = performance.now() - start;
    const code = result.output.find((item) => item.type === 'chunk').code;
    codeBytes = Buffer.byteLength(code);
    writeFileSync(`${directory}/render-bundle.mjs`, code);
    icons = await import(
      `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
    );
  } else {
    const [mui, fluent] = await Promise.all([
      target !== 'fluent' ? import('@mui/icons-material/Alarm') : null,
      target !== 'mui'
        ? import(
            pathToFileURL(
              path.resolve(
                'node_modules/@fluentui/react-icons/lib-cjs/atoms/svg/add.cjs',
              ),
            ).href
          )
        : null,
    ]);
    icons = {
      ...(mui ? { Mui: mui.default } : {}),
      ...(fluent ? { Fluent: fluent.Add24Regular } : {}),
    };
  }
  const importMs = performance.now() - start;
  const unwrap = (component) => component.default ?? component;
  const markup = Object.fromEntries(
    Object.entries(icons).map(([name, component]) => [
      name,
      renderToStaticMarkup(createElement(unwrap(component))),
    ]),
  );
  process.stdout.write(
    `${JSON.stringify({
      variant,
      importMs,
      bundleMs,
      codeBytes,
      markup,
      totalMs: performance.now() - start,
      peakRssBytes: process.resourceUsage().maxRSS * 1024,
    })}\n`,
  );
} else {
  const rows = [];
  for (let round = -1; round < Number(mode ?? 3); round++) {
    for (const variant of round % 2 === 0
      ? ['direct', 'bundled']
      : ['bundled', 'direct']) {
      const child = spawnSync(
        process.execPath,
        [
          process.argv[1],
          '--worker',
          variant,
          ...(target === 'both' ? [] : [`--${target}`]),
        ],
        {
          encoding: 'utf8',
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, NODE_ENV: 'production' },
        },
      );
      assert.equal(child.status, 0, child.stderr || child.stdout);
      const row = JSON.parse(child.stdout);
      if (round >= 0) {
        rows.push({ round, ...row });
      }
    }
  }
  for (const name of Object.keys(rows[0].markup)) {
    assert.equal(
      new Set(rows.map((row) => row.markup[name])).size,
      1,
      `${name} output differs`,
    );
  }
  writeFileSync(
    `${directory}/results-${target}.json`,
    JSON.stringify(rows, null, 2),
  );
  for (const { markup, ...row } of rows) {
    process.stdout.write(`${JSON.stringify(row)}\n`);
  }
}
