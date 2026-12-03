import type { LoaderDefinitionFunction } from 'webpack';
import type { CollectedIcon } from '../collector/create-collector';
import { DEFAULT_ICON_SOURCES } from '../packs/icon-sources';
import {
  createExcludedIconSources,
  type ReactIconsSpritePluginOptions,
} from '../plugin-options';
import { transformModule } from '../transform/transform-module';
import { MODULE_ICONS } from './module-icons';

export type ReactIconsSpriteWebpackLoaderOptions = Pick<
  ReactIconsSpritePluginOptions,
  'exclude'
>;

type SpriteLoader =
  LoaderDefinitionFunction<ReactIconsSpriteWebpackLoaderOptions>;

const reactIconsSpriteLoader: SpriteLoader = async function (
  this,
  source,
): Promise<string> {
  if (this.mode === 'development') {
    return source;
  }

  const id = this.resourcePath;
  const buildInfo = this._module?.buildInfo;

  try {
    if (!buildInfo || !/\.(mjs|cjs|js|jsx|ts|tsx)$/i.test(id)) {
      return source;
    }

    const { exclude } = this.getOptions();
    const excludedIconSources = createExcludedIconSources(exclude);
    const icons: CollectedIcon[] = [];

    const { code, anyReplacements } = transformModule(
      String(source),
      id,
      (pack, exportName) => {
        icons.push({ pack, exportName, importer: id });
      },
      DEFAULT_ICON_SOURCES,
      { excludedSources: excludedIconSources },
    );

    if (!anyReplacements) {
      return source;
    }

    const previous: CollectedIcon[] | undefined = buildInfo[MODULE_ICONS];
    buildInfo[MODULE_ICONS] = previous ? previous.concat(icons) : icons;
    return code;
  } catch (err) {
    this.emitWarning(
      new Error(
        `[react-icons-sprite] Failed to transform ${id}: ${String(err)}`,
      ),
    );
    return source;
  }
};

export default reactIconsSpriteLoader;
