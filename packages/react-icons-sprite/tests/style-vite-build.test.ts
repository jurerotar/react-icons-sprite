import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, expect, test } from 'vitest';
import { reactIconsSprite } from '../src/vite/plugin';

const parent = path.resolve('profiles.local');
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(path.join(parent, 'style-vite-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const install = (epoch: string) => {
  const mui = path.join(root, 'node_modules/@mui/icons-material');
  const fluent = path.join(root, 'node_modules/@fluentui/react-icons');
  mkdirSync(mui, { recursive: true });
  mkdirSync(path.join(fluent, 'lib-cjs/atoms/svg'), { recursive: true });
  mkdirSync(path.join(fluent, 'lib/atoms/svg'), { recursive: true });
  writeFileSync(
    path.join(mui, 'package.json'),
    JSON.stringify({
      name: '@mui/icons-material',
      version: '9.4.0',
      type: 'module',
      exports: { './*': './*.mjs' },
    }),
  );
  writeFileSync(
    path.join(fluent, 'package.json'),
    JSON.stringify({
      name: '@fluentui/react-icons',
      version: '2.0.343',
      type: 'module',
    }),
  );
  const component = `() => React.createElement('svg', {viewBox:'0 0 24 24'}, React.createElement('path', {d:'M0 0', 'data-epoch':'${epoch}'}))`;
  writeFileSync(
    path.join(mui, 'Alarm.mjs'),
    `import React from 'react'; export default ${component};`,
  );
  writeFileSync(
    path.join(fluent, 'lib/atoms/svg/add.js'),
    `import React from 'react'; export const Add24Regular = ${component};`,
  );
  writeFileSync(
    path.join(fluent, 'lib-cjs/atoms/svg/add.cjs'),
    `const React = require('react'); exports.Add24Regular = ${component};`,
  );
};

const verifyBuild = async (sourcemap: boolean) => {
  const entry = path.join(root, 'entry.tsx');
  writeFileSync(
    entry,
    "import {Alarm} from '@mui/icons-material'; import {Add24Regular} from '@fluentui/react-icons'; export const icons = <><Alarm /><Add24Regular /></>;",
  );
  const plugin = reactIconsSprite();
  const filenames: string[] = [];
  for (const epoch of ['one', 'two']) {
    install(epoch);
    const result = await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [plugin],
      resolve: {
        alias: {
          'react-icons-sprite': fileURLToPath(
            new URL('../src/index.ts', import.meta.url),
          ),
        },
      },
      build: {
        write: false,
        minify: false,
        sourcemap,
        lib: { entry, name: 'Fixture', formats: ['es', 'cjs'] },
        rolldownOptions: { external: [/^react(?:\/|$)/] },
      },
    });
    if (!Array.isArray(result)) {
      throw new Error('Expected two output bundles');
    }
    expect(result).toHaveLength(2);
    const names: string[] = [];
    for (const bundle of result) {
      const sprites = bundle.output.filter(
        (item) => item.type === 'asset' && item.fileName.endsWith('.svg'),
      );
      expect(sprites).toHaveLength(1);
      const sprite = sprites[0];
      if (sprite.type !== 'asset') {
        throw new Error('Expected sprite asset');
      }
      const source = String(sprite.source);
      expect(
        source.match(new RegExp(`data-epoch="${epoch}"`, 'g')),
      ).toHaveLength(2);
      const hash = createHash('sha256')
        .update(source)
        .digest('hex')
        .slice(0, 8);
      expect(sprite.fileName).toBe(`react-icons-sprite-${hash}.svg`);
      const chunks = bundle.output.filter((item) => item.type === 'chunk');
      expect(chunks.some((chunk) => chunk.code.includes(sprite.fileName))).toBe(
        true,
      );
      expect(
        chunks.every(
          (chunk) => !chunk.code.includes('__SPRITE_URL_PLACEHOLDER__'),
        ),
      ).toBe(true);
      expect(
        chunks.every((chunk) => Boolean(chunk.map?.mappings) === sourcemap),
      ).toBe(true);
      names.push(sprite.fileName);
    }
    expect(new Set(names).size).toBe(1);
    filenames.push(names[0]);
  }
  expect(filenames[0]).not.toBe(filenames[1]);
};

test.each([true, false])(
  'keeps content hashes and multiple outputs correct across builds (sourcemaps: %s)',
  verifyBuild,
);
