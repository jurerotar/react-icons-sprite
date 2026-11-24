import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareBenchmarkFixture } from './prepare-benchmark-fixture.mjs';

// node scripts/profile-build.mjs demo --sourcemap
// node scripts/profile-build.mjs perf
// Profiles include instrumentation overhead; do not use them as benchmarks.
const worker = process.argv[2] === '--worker';
const target = process.argv[worker ? 3 : 2] ?? 'demo';
assert.ok(['demo', 'perf'].includes(target), 'Target must be demo or perf');
const sourcemap = process.argv.includes('--sourcemap');
const stylingBundle = process.argv.includes('--styling-bundle');
const variantDirectory = stylingBundle ? 'styling-loading' : 'module-loading';
const variantIndex = process.argv.indexOf('--variant');
const variant = variantIndex === -1 ? null : process.argv[variantIndex + 1];
assert.ok(variant === null || ['before', 'after'].includes(variant));
const directory = path.resolve(
  'profiles.local',
  ...(variant
    ? [variantDirectory, `trace-${variant}`]
    : [`${target}${sourcemap ? '-maps' : ''}`]),
);
await mkdir(directory, { recursive: true });

if (!worker) {
  if (target === 'perf') {
    // Keep the local experiment's nested React/Vite installations out of the trace.
    prepareBenchmarkFixture();
  }
  const result = spawnSync(
    process.execPath,
    [
      '--cpu-prof',
      '--cpu-prof-interval=250',
      `--cpu-prof-dir=${directory}`,
      '--cpu-prof-name=process.cpuprofile',
      '--trace-events-enabled',
      '--trace-event-categories=v8,node,node.async_hooks,node.fs.sync,node.fs.async,node.perf',
      `--trace-event-file-pattern=${path.join(directory, 'node-events.trace.json')}`,
      fileURLToPath(import.meta.url),
      '--worker',
      target,
      ...(sourcemap ? ['--sourcemap'] : []),
      ...(variant ? ['--variant', variant] : []),
      ...(stylingBundle ? ['--styling-bundle'] : []),
    ],
    // Match `vite build`, which selects production before loading config/plugins.
    { stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production' } },
  );
  process.exitCode = result.status ?? 1;
} else {
  const { build } = await import('vite');
  const { reactIconsSprite } = await import(
    variant
      ? `../profiles.local/${variantDirectory}/${variant}/plugin.mjs`
      : '../packages/react-icons-sprite/dist/vite/plugin.mjs'
  );
  const react =
    target === 'demo' ? (await import('@vitejs/plugin-react')).default : null;
  const root = path.resolve(
    target === 'demo' ? 'apps/vite-demo' : 'profiles.local/perf-project',
  );
  const events = [];
  const hooks = new Map();
  const now = () => Number(process.hrtime.bigint()) / 1000;
  const observer = {
    name: 'local-build-trace',
    enforce: 'post',
    configResolved(config) {
      for (const plugin of config.plugins) {
        if (plugin.name === 'local-build-trace') {
          continue;
        }
        for (const hook of [
          'buildStart',
          'resolveId',
          'load',
          'transform',
          'buildEnd',
          'renderStart',
          'renderChunk',
          'generateBundle',
          'writeBundle',
          'closeBundle',
        ]) {
          const original = plugin[hook];
          const handler =
            typeof original === 'function' ? original : original?.handler;
          if (typeof handler !== 'function') {
            continue;
          }
          const key = `${plugin.name}:${hook}`;
          const wrapped = function (...args) {
            const start = now();
            const finish = (result) => {
              const duration = now() - start;
              const stats = hooks.get(key) ?? {
                name: key,
                calls: 0,
                totalMs: 0,
                maxMs: 0,
                changed: 0,
              };
              stats.calls++;
              stats.totalMs += duration / 1000;
              stats.maxMs = Math.max(stats.maxMs, duration / 1000);
              if (result != null) {
                stats.changed++;
              }
              hooks.set(key, stats);
              const id =
                hook === 'transform'
                  ? args[1]
                  : hook === 'resolveId' || hook === 'load'
                    ? args[0]
                    : hook === 'renderChunk'
                      ? args[1].fileName
                      : undefined;
              events.push({
                name: key,
                cat: 'plugin.hooks',
                ph: 'X',
                ts: start,
                dur: duration,
                pid: process.pid,
                tid: 1,
                args: { id },
              });
              return result;
            };
            try {
              const result = handler.apply(this, args);
              return result && typeof result.then === 'function'
                ? result.then(finish, (error) => {
                    finish(null);
                    throw error;
                  })
                : finish(result);
            } catch (error) {
              finish(null);
              throw error;
            }
          };
          Object.defineProperty(wrapped, 'name', { value: `trace_${key}` });
          plugin[hook] =
            typeof original === 'function'
              ? wrapped
              : { ...original, handler: wrapped };
        }
      }
    },
  };
  const session = new Session();
  session.connect();
  const compiledScripts = new Set();
  let collectingScripts = false;
  session.on('Debugger.scriptParsed', ({ params }) => {
    if (collectingScripts && params.url) {
      compiledScripts.add(params.url);
    }
  });
  await session.post('Debugger.enable');
  await session.post('Profiler.enable');
  await session.post('Profiler.setSamplingInterval', { interval: 250 });
  await session.post('Profiler.start');
  collectingScripts = true;
  const start = now();
  let result;
  try {
    result = await build({
      configFile: false,
      root,
      logLevel: 'warn',
      mode: 'production',
      plugins: [...(react ? [react()] : []), reactIconsSprite(), observer],
      build: {
        write: false,
        minify: true,
        sourcemap: sourcemap ? 'hidden' : false,
        reportCompressedSize: false,
      },
    });
  } finally {
    const end = now();
    collectingScripts = false;
    const { profile } = await session.post('Profiler.stop');
    session.disconnect();
    events.push({
      name: 'Vite build',
      cat: 'build',
      ph: 'X',
      ts: start,
      dur: end - start,
      pid: process.pid,
      tid: 1,
    });
    await writeFile(
      path.join(directory, 'build.cpuprofile'),
      JSON.stringify(profile),
    );
    await writeFile(
      path.join(directory, 'compiled-scripts.json'),
      JSON.stringify([...compiledScripts], null, 2),
    );
    await writeFile(
      path.join(directory, 'plugin-hooks.trace.json'),
      JSON.stringify({ traceEvents: events }),
    );
    const version = async (name) =>
      JSON.parse(await readFile(`node_modules/${name}/package.json`, 'utf8'))
        .version;
    const summary = {
      target,
      sourcemap,
      node: process.version,
      nodeEnv: process.env.NODE_ENV,
      vite: await version('vite'),
      rolldown: await version('rolldown'),
      buildMs: (end - start) / 1000,
      startUs: start,
      endUs: end,
      method:
        'Instrumented build. Hook times are inclusive wall times and may overlap. CPU samples cover JavaScript; native Rust work is not a full native CPU profile.',
      hooks: [...hooks.values()].sort((a, b) => b.totalMs - a.totalMs),
    };
    await writeFile(
      path.join(directory, 'hooks.json'),
      `${JSON.stringify(summary, null, 2)}\n`,
    );
    process.stdout.write(
      `${JSON.stringify({ directory, ...summary, hooks: summary.hooks.slice(0, 8) })}\n`,
    );
  }
  assert.ok(!Array.isArray(result) && result?.output, 'Expected one output');
  const sprites = result.output.filter(
    (item) => item.type === 'asset' && item.fileName.endsWith('.svg'),
  );
  const chunks = result.output.filter((item) => item.type === 'chunk');
  assert.equal(sprites.length, 1);
  assert.ok(chunks.some((item) => item.code.includes(sprites[0].fileName)));
  assert.ok(
    chunks.every((item) => !item.code.includes('__SPRITE_URL_PLACEHOLDER__')),
  );
  if (target === 'perf') {
    const icons = JSON.parse(
      await readFile(path.join(root, 'icons.json'), 'utf8'),
    );
    assert.equal(
      (String(sprites[0].source).match(/<symbol /g) ?? []).length,
      icons.length,
    );
  }
}
