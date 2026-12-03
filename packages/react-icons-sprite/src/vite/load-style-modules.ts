import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { build, version } from 'vite';
import type { CollectedIcon } from '../collector/create-collector';
import type { IconModuleLoader } from '../sprite/render-icon';

type Entry = {
  specifier: string;
  filename: string;
  exportName: string;
  family: 'mui' | 'fluent';
  resolve: (module: Record<string, unknown>) => void;
  reject: (error: unknown) => void;
};

const require = createRequire(import.meta.url);
const muiClassNameGenerator = /[/\\]@mui[/\\]utils[/\\]ClassNameGenerator[/\\]/;
const requireRuntime = (id: string) => {
  const module = require(id);
  // CJS output expects an external's default value as module.exports. Node's
  // require(esm) returns a namespace, so unwrap this shared ESM singleton.
  return muiClassNameGenerator.test(id) ? (module.default ?? module) : module;
};

// Bundle only the combined graph: amortizing Vite's setup cost needs both
// libraries. Keep this build-scoped; no generated files or persistent cache.
export const createStyleModuleLoader = (
  root: string,
  mode: string,
  icons: readonly CollectedIcon[],
): IconModuleLoader | undefined => {
  if (!version.startsWith('8.') || !process.features.require_module) {
    return undefined;
  }
  const builtins = icons.filter((icon) => !icon.importPath);
  if (
    !builtins.some((icon) => /^@mui\/icons-material(?:\/|$)/.test(icon.pack)) ||
    !builtins.some((icon) =>
      /^@fluentui\/react-icons(?:\/svg(?:\/.*)?)?$/.test(icon.pack),
    )
  ) {
    return undefined;
  }
  let queue: Entry[] = [];
  const pending = new Map<string, Promise<Record<string, unknown>>>();
  const direct = (entries: Entry[]) => {
    for (const { specifier, resolve, reject } of entries) {
      import(specifier).then(resolve, reject);
    }
  };
  const flush = async () => {
    const entries = queue;
    queue = [];
    if (
      !entries.some((entry) => entry.family === 'mui') ||
      !entries.some((entry) => entry.family === 'fluent')
    ) {
      direct(entries);
      return;
    }
    try {
      const entryId = '\0react-icons-sprite:style-runtime';
      const source = entries
        .map(
          (entry, index) =>
            `export { ${entry.family === 'mui' ? 'default' : entry.exportName} as i${index} } from ${JSON.stringify(entry.filename)};`,
        )
        .join('\n');
      const result = await build({
        configFile: false,
        root,
        mode,
        logLevel: 'silent',
        publicDir: false,
        ssr: { noExternal: true },
        plugins: [
          {
            name: 'react-icons-sprite:style-runtime',
            resolveId: (id) => (id === entryId ? id : null),
            load: (id) => (id === entryId ? source : null),
          },
        ],
        build: {
          ssr: true,
          write: false,
          minify: false,
          sourcemap: false,
          watch: null,
          reportCompressedSize: false,
          rolldownOptions: {
            input: entryId,
            makeAbsoluteExternalsRelative: false,
            external: (id) =>
              /^(?:react|react-dom)(?:\/|$)/.test(id) ||
              // Preserve MUI's configurable singleton rather than cloning it.
              muiClassNameGenerator.test(id),
            output: {
              format: 'cjs',
              codeSplitting: false,
              // Use the renderer's React instance, including for nested installs.
              paths: (id) => {
                if (path.isAbsolute(id)) {
                  return id;
                }
                const url = import.meta.resolve(id);
                return url.startsWith('file:') ? fileURLToPath(url) : url;
              },
            },
          },
        },
      });
      if (Array.isArray(result) || !('output' in result)) {
        direct(entries);
        return;
      }
      const chunks = result.output.filter((item) => item.type === 'chunk');
      if (chunks.length !== 1 || result.output.length !== 1) {
        direct(entries);
        return;
      }
      // A disposable CommonJS scope avoids permanently caching a new generated
      // ESM data URL in Node for every watch rebuild.
      const filename = path.join(
        root,
        '__react-icons-sprite-style-runtime__.cjs',
      );
      const module: { exports: Record<string, unknown> } = { exports: {} };
      const evaluate = compileFunction(
        `"use strict";\n${chunks[0].code}`,
        ['require', 'module', 'exports', '__filename', '__dirname'],
        { filename },
      );
      evaluate(requireRuntime, module, module.exports, filename, root);
      for (const [index, entry] of entries.entries()) {
        const component = module.exports[`i${index}`];
        entry.resolve({ default: component, [entry.exportName]: component });
      }
    } catch {
      // Unsupported graphs retain the existing import and error behavior.
      direct(entries);
    }
  };
  return (specifier, pack, exportName) => {
    if (
      !specifier.startsWith('file:') ||
      !/^[A-Za-z_$][\w$]*$/.test(exportName)
    ) {
      return undefined;
    }
    let filename = fileURLToPath(specifier);
    let family: Entry['family'];
    if (
      /^@mui\/icons-material(?:\/|$)/.test(pack) &&
      filename.endsWith('.mjs')
    ) {
      family = 'mui';
    } else if (
      /^@fluentui\/react-icons(?:\/svg(?:\/.*)?)?$/.test(pack) &&
      /[/\\]lib-cjs[/\\]atoms[/\\]svg[/\\][^/\\]+\.(?:cjs|js)$/.test(filename)
    ) {
      family = 'fluent';
      filename = filename
        .replace(/([/\\])lib-cjs([/\\])/, '$1lib$2')
        .replace(/\.cjs$/, '.js');
      if (!existsSync(filename)) {
        return undefined;
      }
    } else {
      return undefined;
    }
    const key = JSON.stringify([specifier, exportName]);
    let promise = pending.get(key);
    if (!promise) {
      promise = new Promise((resolve, reject) => {
        queue.push({
          specifier,
          filename,
          exportName,
          family,
          resolve,
          reject,
        });
      });
      pending.set(key, promise);
      if (queue.length === 1) {
        queueMicrotask(flush);
      }
    }
    return promise;
  };
};
