import { fileURLToPath } from 'node:url';
import { unstable_ClassNameGenerator } from '@mui/material/className';
import { expect, test, vi } from 'vitest';
import { buildSprite } from '../src/sprite/build-sprite';
import {
  createIconRenderer,
  type IconModuleLoader,
} from '../src/sprite/render-icon';
import { createStyleModuleLoader } from '../src/vite/load-style-modules';

// Native per-icon modules do not expose this synthesized default/named alias.
// Check it so equivalence cannot accidentally pass through native fallback.
const assertBundled =
  (loader: IconModuleLoader | undefined): IconModuleLoader =>
  (specifier, pack, name) => {
    const pending = loader?.(specifier, pack, name);
    expect(pending).toBeDefined();
    return pending?.then((module) => {
      expect(module[name]).toBe(module.default);
      return module;
    });
  };

test('preserves geometry, stroke/fill, accessibility, and styling classes across selected MUI and Fluent exports', async () => {
  const icons = [
    { pack: '@fluentui/react-icons/svg/add', exportName: 'Add24Regular' },
    ...['Alarm', 'Settings', 'FavoriteBorder'].map((exportName) => ({
      pack: '@mui/icons-material',
      exportName,
    })),
    ...[
      'Add24Regular',
      'Add20Filled',
      'ArrowLeft24Regular',
      'Alert24Filled',
    ].map((exportName) => ({ pack: '@fluentui/react-icons', exportName })),
  ];
  const baseDir = process.cwd();
  const expected = await buildSprite(icons, { baseDir });
  const source = await buildSprite(icons, {
    baseDir,
    loadModule: assertBundled(
      createStyleModuleLoader(baseDir, 'production', icons),
    ),
  });
  expect(source).toBe(expected);
});

test('preserves a configured MUI class-name generator', async () => {
  const icons = [
    { pack: '@mui/icons-material', exportName: 'Alarm' },
    { pack: '@fluentui/react-icons', exportName: 'Add24Regular' },
  ];
  unstable_ClassNameGenerator.configure((name) => `custom-${name}`);
  try {
    const baseDir = process.cwd();
    const expected = await buildSprite(icons, { baseDir });
    expect(expected).toContain('custom-MuiSvgIcon-root');
    expect(
      await buildSprite(icons, {
        baseDir,
        loadModule: assertBundled(
          createStyleModuleLoader(baseDir, 'production', icons),
        ),
      }),
    ).toBe(expected);
  } finally {
    unstable_ClassNameGenerator.reset();
  }
});

test('keeps explicit import overrides independent of the optimized loader', async () => {
  const loadModule = vi.fn(() => {
    throw new Error('Override must not be optimized');
  });
  const render = createIconRenderer(loadModule);
  const icon = await render('@mui/icons-material', 'CustomSearch', {
    importPath: './fixtures/custom-icons.mjs',
    importer: fileURLToPath(import.meta.url),
  });
  expect(icon.viewBox).toBe('0 0 16 16');
  expect(loadModule).not.toHaveBeenCalled();
});
