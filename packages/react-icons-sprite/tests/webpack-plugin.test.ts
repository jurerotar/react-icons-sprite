import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'tsdown';
import { expect, test } from 'vitest';
import webpack, { type Configuration, type MultiStats } from 'webpack';
import type * as spritePlugin from '../src/webpack/plugin';

test('parallel Webpack compilations emit only their own icon symbols', async () => {
  const parent = path.resolve('profiles.local');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'webpack-sprites-'));

  try {
    // Exercise the same separate plugin and loader entries users install.
    const outDir = path.join(root, 'plugin');
    await build({
      config: false,
      entry: {
        plugin: fileURLToPath(
          new URL('../src/webpack/plugin.ts', import.meta.url),
        ),
        loader: fileURLToPath(
          new URL('../src/webpack/loader.ts', import.meta.url),
        ),
        runtime: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
      },
      outDir,
      format: 'esm',
      dts: false,
      logLevel: 'silent',
      deps: { neverBundle: [/^react(?:-dom)?(?:\/|$)/] },
    });
    const require = createRequire(import.meta.url);
    const { ReactIconsSpriteWebpackPlugin } = require(
      path.join(outDir, 'plugin.mjs'),
    ) as typeof spritePlugin;

    const gate = path.join(root, 'gate.cjs');
    writeFileSync(
      gate,
      `const waiting = [];
module.exports = function (source) {
  if (waiting.length === 2) return source;
  const done = this.async();
  waiting.push(() => done(null, source));
  // Both compilations must be active before either sprite loader runs.
  if (waiting.length === 2) for (const release of waiting) release();
};`,
    );
    const transpile = path.join(root, 'transpile.cjs');
    writeFileSync(
      transpile,
      `module.exports = async function (source) {
  const { transformWithOxc } = await import('vite');
  return (await transformWithOxc(source, this.resourcePath, {
    jsx: { runtime: 'automatic' },
  })).code;
};`,
    );

    const names = ['Circle', 'Square'];
    const configurations = names.map((icon): Configuration => {
      const entry = path.join(root, `${icon}.tsx`);
      writeFileSync(
        entry,
        `import { ${icon} } from 'lucide-react'; console.log(<${icon} />);`,
      );
      return {
        name: icon,
        context: root,
        mode: 'production',
        cache: { type: 'memory' },
        entry,
        output: { path: path.join(root, icon), filename: 'entry.js' },
        optimization: { minimize: false },
        resolve: {
          alias: { 'react-icons-sprite$': path.join(outDir, 'runtime.mjs') },
        },
        module: {
          rules: [
            {
              test: /\.tsx$/,
              use: [transpile, path.join(outDir, 'loader.mjs'), gate],
            },
          ],
        },
        plugins: [new ReactIconsSpriteWebpackPlugin()],
      };
    });
    const compiler = webpack(Object.assign(configurations, { parallelism: 2 }));
    const run = () =>
      new Promise<MultiStats>((resolve, reject) => {
        compiler.run((error, result) => {
          if (error || !result) {
            reject(error ?? new Error('Webpack returned no build stats'));
          } else {
            resolve(result);
          }
        });
      });
    try {
      for (const cached of [false, true]) {
        const stats = await run();
        expect(
          stats.hasErrors(),
          stats.toString({ all: false, errors: true }),
        ).toBe(false);
        for (const [index, icon] of names.entries()) {
          const compilation = stats.stats[index].compilation;
          const entryModule = [...compilation.modules].find(
            (module) =>
              module.nameForCondition() === configurations[index].entry,
          );
          expect(entryModule).toBeDefined();
          expect(compilation.builtModules.has(entryModule!)).toBe(!cached);
          const sprites = compilation
            .getAssets()
            .filter(({ name }) => name.endsWith('.svg'));
          expect(sprites).toHaveLength(1);
          const sprite = readFileSync(
            path.join(root, icon, sprites[0].name),
            'utf8',
          );
          expect(
            [...sprite.matchAll(/<symbol id="([^"]+)"/g)].map(([, id]) => id),
          ).toEqual([`ri-lucide-react-${icon}`]);
          const chunk = readFileSync(path.join(root, icon, 'entry.js'), 'utf8');
          expect(chunk).toContain(`/${sprites[0].name}`);
          expect(chunk).toContain(`ri-lucide-react-${icon}`);
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        compiler.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
