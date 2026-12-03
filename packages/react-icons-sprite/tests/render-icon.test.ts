import { fileURLToPath } from 'node:url';
import { forwardRef } from 'react';
import { describe, expect, test } from 'vitest';
import {
  extractSymbolAttributes,
  isFontAwesomeIconDefinition,
  isHugeiconsIconDefinition,
  isRenderableComponent,
  renderIcon,
} from '../src/sprite/render-icon';

const FunctionIcon = () => null;
const ForwardRefIcon = forwardRef<SVGSVGElement>((_props, _ref) => null);

describe('isRenderableComponent', () => {
  test('accepts function components', () => {
    expect(isRenderableComponent(FunctionIcon)).toBe(true);
  });

  test('accepts forwardRef components', () => {
    expect(isRenderableComponent(ForwardRefIcon)).toBe(true);
  });

  test('rejects non-component exports', () => {
    expect(isRenderableComponent({})).toBe(false);
    expect(isRenderableComponent(null)).toBe(false);
    expect(isRenderableComponent('SunIcon')).toBe(false);
  });
});

describe('extractSymbolAttributes', () => {
  test('keeps fill and stroke-related svg attributes needed by outline icons', () => {
    const markup =
      '<svg xmlns="http://www.w3.org/2000/svg" id="source-root" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>';

    expect(extractSymbolAttributes(markup)).toBe(
      'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"',
    );
  });
});

describe('isFontAwesomeIconDefinition', () => {
  test('accepts valid FontAwesome icon definition objects', () => {
    expect(
      isFontAwesomeIconDefinition({
        icon: [512, 512, [], 'f0f4', 'M0 0h24v24H0z'],
      }),
    ).toBe(true);
  });

  test('rejects invalid icon definition shapes', () => {
    expect(isFontAwesomeIconDefinition(null)).toBe(false);
    expect(isFontAwesomeIconDefinition({ icon: [] })).toBe(false);
    expect(
      isFontAwesomeIconDefinition({
        icon: ['512', 512, [], 'f0f4', 'M0 0h24v24H0z'],
      }),
    ).toBe(false);
  });
});

describe('isHugeiconsIconDefinition', () => {
  test('accepts valid Hugeicons icon definition arrays', () => {
    expect(
      isHugeiconsIconDefinition([
        ['path', { d: 'M0 0h24v24H0z', stroke: 'currentColor' }],
      ]),
    ).toBe(true);
  });

  test('rejects invalid Hugeicons icon definition shapes', () => {
    expect(isHugeiconsIconDefinition(null)).toBe(false);
    expect(isHugeiconsIconDefinition({})).toBe(false);
    expect(isHugeiconsIconDefinition([['path']])).toBe(false);
  });
});

describe('renderIcon', () => {
  test.each(['RiAlarmFill', 'RiSearchLine', 'RiHeartLine'])(
    'preserves Remix Icon %s geometry and attributes when using native ESM',
    async (name) => {
      const pack = '@remixicon/react';
      const expected = await renderIcon(pack, name, {
        importPath: new URL('./index.js', import.meta.resolve(pack)).href,
      });
      expect(await renderIcon(pack, name, { baseDir: process.cwd() })).toEqual(
        expected,
      );
    },
  );

  test.each([
    'Settings2',
    'Maximize2',
    'Minimize2',
    'Settings2Icon',
    'LucideSettings2',
    'AlarmCheck',
  ])('renders Lucide %s using the installed version', async (exportName) => {
    const rendered = await renderIcon('lucide-react', exportName, {
      baseDir: process.cwd(),
    });
    expect(rendered.viewBox).toBe('0 0 24 24');
    expect(rendered.symbolBody).toMatch(/<(path|line|circle)\b/);
  });

  test('unwraps nested CommonJS default icon exports', async () => {
    const rendered = await renderIcon('@ant-design/icons', 'AlertOutlined', {
      baseDir: process.cwd(),
    });

    expect(rendered.viewBox).toBe('64 64 896 896');
    expect(rendered.symbolBody).toContain('<path');
  });

  test('renders Hugeicons icon definition exports', async () => {
    const rendered = await renderIcon(
      '@hugeicons/core-free-icons',
      'GlobalSearchIcon',
      {
        baseDir: process.cwd(),
      },
    );

    expect(rendered.viewBox).toBe('0 0 24 24');
    expect(rendered.symbolAttributes).toContain('fill="none"');
    expect(rendered.symbolBody).toContain('<path');
  });

  test('renders a custom relative icon module in react-icons/lucide shape', async () => {
    const rendered = await renderIcon(
      './fixtures/custom-icons.mjs',
      'CustomSearch',
      {
        importer: fileURLToPath(import.meta.url),
      },
    );

    expect(rendered.viewBox).toBe('0 0 16 16');
    expect(rendered.symbolAttributes).toContain('fill="none"');
    expect(rendered.symbolBody).toContain('<path');
  });

  test('renders all Pillage First graphics icon components without root svg ids', async () => {
    const pillageFirstIcons = [
      'PillageFirstCatapult',
      'PillageFirstCavalryDefence',
      'PillageFirstClay',
      'PillageFirstDefence',
      'PillageFirstHorse',
      'PillageFirstInfantryDefence',
      'PillageFirstIron',
      'PillageFirstScroll',
      'PillageFirstWheat',
      'PillageFirstWheatOff',
      'PillageFirstWood',
    ];

    await Promise.all(
      pillageFirstIcons.map(async (exportName) => {
        const rendered = await renderIcon(
          '@pillage-first/graphics',
          exportName,
          {
            baseDir: process.cwd(),
          },
        );

        expect(rendered.viewBox).not.toBe('');
        expect(rendered.symbolAttributes).not.toContain('id=');
        expect(rendered.symbolBody).toMatch(
          /<(path|g|circle|rect|polygon|polyline|line|ellipse)\b/,
        );
      }),
    );
  });
});
