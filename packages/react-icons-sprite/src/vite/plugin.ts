import MagicString from 'magic-string';
import type { Plugin } from 'vite';
import { createCollector } from '../collector/create-collector';
import { REACT_ICONS_SPRITE_URL_PLACEHOLDER } from '../index';
import { DEFAULT_ICON_SOURCES } from '../packs/icon-sources';
import {
  createExcludedIconSources,
  type ReactIconsSpritePluginOptions,
} from '../plugin-options';
import { buildSprite } from '../sprite/build-sprite';
import { createSpriteAsset } from '../sprite/create-sprite-asset';
import {
  createIconRenderer,
  type IconModuleLoader,
} from '../sprite/render-icon';
import { transformModule } from '../transform/transform-module';
import { createStyleModuleLoader } from './load-style-modules';

export type ReactIconsSpriteVitePluginOptions = ReactIconsSpritePluginOptions;

export const reactIconsSprite = (
  options: ReactIconsSpriteVitePluginOptions = {},
): Plugin => {
  const { outputDir } = options;
  const excludedIconSources = createExcludedIconSources(options.exclude);

  const collector = createCollector();
  let root = process.cwd();
  let base = '/';
  let mode = 'production';
  let loadModule: IconModuleLoader | undefined;
  const createRenderer = () =>
    createIconRenderer((specifier, pack, exportName) =>
      loadModule?.(specifier, pack, exportName),
    );
  let renderIcon = createRenderer();
  let spritePromise: Promise<{ source: string; fileName: string }> | undefined;

  const getSprite = () => {
    if (spritePromise) {
      return spritePromise;
    }
    const icons = collector.toList();
    loadModule = createStyleModuleLoader(root, mode, icons);
    spritePromise = buildSprite(icons, { baseDir: root, renderIcon }).then(
      (source) => createSpriteAsset(source, outputDir),
    );
    return spritePromise;
  };

  return {
    name: 'vite-plugin-react-icons-sprite',
    enforce: 'pre',
    apply: 'build',

    buildStart() {
      collector.clear();
      // Rolldown reruns this hook for each output; watch rebuilds need fresh data.
      if (this.meta.watchMode || !spritePromise) {
        spritePromise = undefined;
        loadModule = undefined;
        renderIcon = createRenderer();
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
              void renderIcon.preload(pack, exportName, {
                baseDir: root,
                importer: cleanId,
              });
            },
            DEFAULT_ICON_SOURCES,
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
