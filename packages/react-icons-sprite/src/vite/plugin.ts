import { createHash } from 'node:crypto';
import MagicString from 'magic-string';
import type { Plugin } from 'vite';
import { createCollector } from '../collector/create-collector';
import { REACT_ICONS_SPRITE_URL_PLACEHOLDER } from '../index';
import {
  createExcludedIconSources,
  createIconSources,
  createSpriteAssetName,
  type ReactIconsSpritePluginOptions,
} from '../plugin-options';
import { buildSprite } from '../sprite/build-sprite';
import { transformModule } from '../transform/transform-module';
import { createStyleModuleLoader } from './load-style-modules';

export type ReactIconsSpriteVitePluginOptions = ReactIconsSpritePluginOptions;

export const reactIconsSprite = (
  options: ReactIconsSpriteVitePluginOptions = {},
): Plugin => {
  const { outputDir } = options;
  const iconSources = createIconSources();
  const excludedIconSources = createExcludedIconSources(options.exclude);

  const collector = createCollector();
  let root = process.cwd();
  let base = '/';
  let mode = 'production';
  let spritePromise: Promise<{ source: string; fileName: string }> | undefined;

  const getSprite = () => {
    if (spritePromise) {
      return spritePromise;
    }
    const icons = collector.toList();
    spritePromise = buildSprite(icons, {
      baseDir: root,
      loadModule: createStyleModuleLoader(root, mode, icons),
    }).then((source) => {
      const hash = createHash('sha256')
        .update(source)
        .digest('hex')
        .slice(0, 8);

      return {
        source,
        fileName: createSpriteAssetName(
          `react-icons-sprite-${hash}.svg`,
          outputDir,
        ),
      };
    });
    return spritePromise;
  };

  return {
    name: 'vite-plugin-react-icons-sprite',
    enforce: 'pre',
    apply: 'build',

    buildStart() {
      collector.clear();
      // Rolldown reruns this hook for each output; watch rebuilds need fresh data.
      if (this.meta.watchMode) {
        spritePromise = undefined;
      }
    },

    closeBundle() {
      spritePromise = undefined;
    },

    configResolved(config) {
      root = config.root;
      base = config.base;
      mode = config.mode;
    },

    transform: {
      filter: {
        id: /\.(mjs|cjs|js|jsx|ts|tsx)(?:\?[\s\S]*)?$/,
        // Keep this conservative: escaped import sources are decoded by the parser.
        code: /</,
      },
      async handler(code, id) {
        const cleanId = id.split('?', 1)[0];
        if (!/\.(mjs|cjs|js|jsx|ts|tsx)$/.test(cleanId)) {
          return null;
        }

        try {
          const {
            code: next,
            map,
            anyReplacements,
          } = transformModule(
            code,
            id,
            (pack, exportName) => {
              collector.add(pack, exportName, {
                importer: cleanId,
              });
            },
            iconSources,
            { excludedSources: excludedIconSources },
          );
          if (!anyReplacements) {
            return null;
          }
          return {
            code: next,
            map,
          };
        } catch (error) {
          console.error(error);
          // If parsing fails, skip transforming this module.
          return null;
        }
      },
    },

    async renderStart() {
      // Each output emits its asset; rendering and hashing are shared by the build.
      const { source, fileName } = await getSprite();
      this.emitFile({
        type: 'asset',
        source,
        fileName,
      });
    },

    renderChunk: {
      filter: { code: /__SPRITE_URL_PLACEHOLDER__/ },
      async handler(code, _chunk, outputOptions) {
        if (!code.includes(REACT_ICONS_SPRITE_URL_PLACEHOLDER)) {
          return null;
        }
        const { fileName } = await getSprite();
        // The marker can occur in single/double quoted strings or templates.
        const url = JSON.stringify(`${base}${fileName}`)
          .slice(1, -1)
          .replace(
            /['`$]/g,
            (character) =>
              `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
          );
        if (!outputOptions.sourcemap) {
          return {
            code: code.replaceAll(REACT_ICONS_SPRITE_URL_PLACEHOLDER, url),
            map: null,
          };
        }
        const rendered = new MagicString(code).replaceAll(
          REACT_ICONS_SPRITE_URL_PLACEHOLDER,
          url,
        );
        return {
          code: rendered.toString(),
          // Word boundaries preserve token positions without mapping every character.
          map: rendered.generateMap({ hires: 'boundary' }),
        };
      },
    },
  };
};
