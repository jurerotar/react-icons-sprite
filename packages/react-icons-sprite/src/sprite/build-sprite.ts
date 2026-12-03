import type { CollectedIcon } from '../collector/create-collector';
import { computeIconId } from '../utils/compute-icon-id';
import { createIconRenderer, type IconModuleLoader } from './render-icon';

type BuildSpriteOptions = {
  baseDir?: string;
  loadModule?: IconModuleLoader;
  renderIcon?: ReturnType<typeof createIconRenderer>;
};

export const buildSprite = async (
  icons: CollectedIcon[],
  options: BuildSpriteOptions = {},
): Promise<string> => {
  if (!icons.length) {
    return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  }

  const renderIcon =
    options.renderIcon ?? createIconRenderer(options.loadModule);

  const symbols = await Promise.all(
    icons.map(async ({ pack, exportName, importer, importPath }) => {
      const rendered = await renderIcon(pack, exportName, {
        baseDir: options.baseDir,
        importer,
        importPath,
      });
      const id = computeIconId(pack, exportName);
      const symbolAttributes = rendered.symbolAttributes
        ? ` ${rendered.symbolAttributes}`
        : '';

      return `<symbol id="${id}" viewBox="${rendered.viewBox}"${symbolAttributes}>${rendered.symbolBody}</symbol>`;
    }),
  );

  const gradients: string[] = [];
  // Work on serialized SVG after rendering, preserving each gradient's IDs
  // and references (including href references between gradients).
  const body = symbols
    .join('')
    .replace(
      /<(linearGradient|radialGradient)\b[^>]*(?:\/>|>[\s\S]*?<\/\1>)/gu,
      (gradient) => {
        gradients.push(gradient);
        return '';
      },
    );
  const defs = gradients.length ? `<defs>${gradients.join('')}</defs>` : '';

  // Firefox cannot paint gradients inside externally referenced symbols.
  // Hoist them outside the symbols and keep their ancestors displayable.
  // Symbols themselves do not render until referenced by <use>.
  return `<svg xmlns="http://www.w3.org/2000/svg">${defs}${body}</svg>`;
};
