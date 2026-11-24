import { expect, test, vi } from 'vitest';
import loader, {
  type ReactIconsSpriteWebpackLoaderOptions,
} from '../src/webpack/loader';
import { MODULE_ICONS } from '../src/webpack/module-icons';

const source = `import { Alarm } from 'lucide-react';
export const Example = () => <Alarm />;`;

test.each([undefined, /^lucide-react$/, [/^lucide-react$/]])(
  'passes configured exclusions from loader options to the transform: %s',
  async (exclude) => {
    const buildInfo = {};
    const emitWarning = vi.fn();
    const getOptions = vi.fn(
      (): ReactIconsSpriteWebpackLoaderOptions => ({ exclude }),
    );
    const context = {
      mode: 'production',
      resourcePath: '/project/src/icons.tsx',
      _module: { buildInfo },
      getOptions,
      emitWarning,
    } as unknown as ThisParameterType<typeof loader>;
    const result = await loader.call(context, source);
    expect(getOptions).toHaveBeenCalledOnce();
    expect(emitWarning).not.toHaveBeenCalled();
    if (exclude) {
      expect(result).toBe(source);
      expect(buildInfo).not.toHaveProperty(MODULE_ICONS);
    } else {
      expect(result).toContain('iconId="ri-lucide-react-Alarm"');
      expect(buildInfo).toHaveProperty(MODULE_ICONS, [
        {
          pack: 'lucide-react',
          exportName: 'Alarm',
          importer: context.resourcePath,
        },
      ]);
    }
  },
);
