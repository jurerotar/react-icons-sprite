import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ComponentType, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  hasVersionedIconResolver,
  type ImportResolver,
  selectIconImportResolver,
} from '../packs/icon-resolvers';

export type RenderedIcon = {
  symbolBody: string;
  viewBox: string;
  symbolAttributes: string;
};

export type IconModuleLoader = (
  specifier: string,
  pack: string,
  exportName: string,
) => Promise<Record<string, unknown>> | undefined;

const SVG_INNER_RE = /<svg\b[^>]*>([\s\S]*?)<\/svg>/i;
const VIEWBOX_RE = /viewBox=["']([^"']+)["']/i;
const SVG_OPEN_RE = /<svg\b([^>]*)>/i;
const SVG_ATTR_RE = /([:\w-]+)=("[^"]*"|'[^']*')/g;

const OMITTED_SVG_ATTRIBUTES = new Set([
  'xmlns',
  'viewBox',
  'width',
  'height',
  'id',
]);

type PackageJson = {
  version?: string;
  exports?: unknown;
  module?: string;
  main?: string;
};

type RenderIconOptions = {
  baseDir?: string;
  importer?: string;
  importPath?: string;
};

type PackageInfo = {
  manifest: PackageJson;
  resolveImport: ImportResolver;
  resolvedUrls: Map<string, string | null>;
};

type ResolutionCache = {
  loadModule?: IconModuleLoader;
  roots: Map<string, string | null>;
  packages: Map<string, PackageInfo>;
  files: Map<string, boolean>;
  imports: Map<string, Promise<Record<string, unknown>>>;
};

const readPackageInfo = (
  packageRoot: string,
  packageName: string,
  cache: ResolutionCache,
): PackageInfo => {
  let info = cache.packages.get(packageRoot);
  if (!info) {
    const manifest = JSON.parse(
      readFileSync(path.join(packageRoot, 'package.json'), 'utf8'),
    ) as PackageJson;
    info = {
      manifest,
      resolveImport: selectIconImportResolver(packageName, manifest.version),
      resolvedUrls: new Map(),
    };
    cache.packages.set(packageRoot, info);
  }
  return info;
};

const parsePackageSpecifier = (
  specifier: string,
): { packageName: string; subpath: string } | null => {
  if (specifier.startsWith('.') || path.isAbsolute(specifier)) {
    return null;
  }

  const parts = specifier.split('/');
  const packageName = specifier.startsWith('@')
    ? `${parts[0]}/${parts[1]}`
    : parts[0];
  const rest = parts.slice(specifier.startsWith('@') ? 2 : 1).join('/');

  return {
    packageName,
    subpath: rest ? `./${rest}` : '.',
  };
};

const findPackageRoot = (
  packageName: string,
  baseDir: string,
  cache: ResolutionCache,
): string | null => {
  let current = path.resolve(baseDir);
  const visited: string[] = [];
  let root: string | null;
  while (true) {
    const key = JSON.stringify([packageName, current]);
    const cachedRoot = cache.roots.get(key);
    if (cachedRoot !== undefined) {
      root = cachedRoot;
      break;
    }
    visited.push(key);
    const candidate = path.join(current, 'node_modules', packageName);
    if (existsSync(path.join(candidate, 'package.json'))) {
      root = candidate;
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      root = null;
      break;
    }
    current = parent;
  }
  // Sibling importers can reuse the shared part of their directory walk.
  for (const key of visited) {
    cache.roots.set(key, root);
  }
  return root;
};

const pickExportTarget = (value: unknown): string | null => {
  if (typeof value === 'string') {
    return value;
  }

  if (!value || typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  return (
    pickExportTarget(record.import) ??
    pickExportTarget(record.default) ??
    pickExportTarget(record.module) ??
    pickExportTarget(record.require)
  );
};

const resolveExportTarget = (
  exportsField: unknown,
  subpath: string,
): string | null => {
  if (typeof exportsField === 'string' || Array.isArray(exportsField)) {
    return subpath === '.' ? pickExportTarget(exportsField) : null;
  }

  if (!exportsField || typeof exportsField !== 'object') {
    return null;
  }

  const exportsRecord = exportsField as Record<string, unknown>;

  const exact = pickExportTarget(exportsRecord[subpath]);
  if (exact) {
    return exact;
  }

  for (const [key, value] of Object.entries(exportsRecord)) {
    if (!key.includes('*')) {
      continue;
    }

    const [prefix, suffix] = key.split('*');
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) {
      continue;
    }

    const matched = subpath.slice(
      prefix.length,
      subpath.length - suffix.length,
    );
    const target = pickExportTarget(value);
    if (target) {
      return target.replaceAll('*', matched);
    }
  }

  return null;
};

const fileExists = (filePath: string, cache: ResolutionCache): boolean => {
  const cached = cache.files.get(filePath);
  if (cached !== undefined) {
    return cached;
  }
  let exists: boolean;
  try {
    exists = statSync(filePath).isFile();
  } catch {
    exists = false;
  }
  cache.files.set(filePath, exists);
  return exists;
};

const FILE_EXTENSIONS = ['.mjs', '.js', '.cjs', '.jsx', '.ts', '.tsx'];

const resolveFileCandidate = (
  filePath: string,
  cache: ResolutionCache,
): string | null => {
  if (fileExists(filePath, cache)) {
    return filePath;
  }
  for (const extension of FILE_EXTENSIONS) {
    const candidate = `${filePath}${extension}`;
    if (fileExists(candidate, cache)) {
      return candidate;
    }
  }
  for (const extension of FILE_EXTENSIONS) {
    const candidate = path.join(filePath, `index${extension}`);
    if (fileExists(candidate, cache)) {
      return candidate;
    }
  }
  return null;
};

const findPackageFile = (
  packageRoot: string,
  subpath: string,
  packageJson: PackageJson,
  cache: ResolutionCache,
): string | null => {
  const exportTarget = resolveExportTarget(packageJson.exports, subpath);

  if (exportTarget) {
    const resolved = resolveFileCandidate(
      path.join(packageRoot, exportTarget),
      cache,
    );
    if (resolved) {
      return resolved;
    }
  }

  if (subpath === '.') {
    const entry = packageJson.module ?? packageJson.main;
    if (entry) {
      return resolveFileCandidate(path.join(packageRoot, entry), cache);
    }
  }

  return resolveFileCandidate(path.join(packageRoot, subpath), cache);
};

const resolvePackageUrl = (
  packageRoot: string,
  subpath: string,
  info: PackageInfo,
  cache: ResolutionCache,
): string | null => {
  const cached = info.resolvedUrls.get(subpath);
  if (cached !== undefined) {
    return cached;
  }
  const file = findPackageFile(packageRoot, subpath, info.manifest, cache);
  const url = file ? pathToFileURL(file).href : null;
  info.resolvedUrls.set(subpath, url);
  return url;
};

const resolveFromBaseDir = (
  specifier: string,
  baseDir: string,
  cache: ResolutionCache,
): string | null => {
  const parsed = parsePackageSpecifier(specifier);
  if (!parsed) {
    return null;
  }
  const packageRoot = findPackageRoot(parsed.packageName, baseDir, cache);
  return packageRoot
    ? resolvePackageUrl(
        packageRoot,
        parsed.subpath,
        readPackageInfo(packageRoot, parsed.packageName, cache),
        cache,
      )
    : null;
};

const resolveImportSpecifier = (
  specifier: string,
  options: RenderIconOptions,
  cache: ResolutionCache,
): string => {
  if (path.isAbsolute(specifier)) {
    const resolved = resolveFileCandidate(specifier, cache);
    return pathToFileURL(resolved ?? specifier).href;
  }

  if (specifier.startsWith('.') && options.importer) {
    const importerPath = options.importer.split('?', 1)[0];
    const resolved = resolveFileCandidate(
      path.resolve(path.dirname(importerPath), specifier),
      cache,
    );
    if (resolved) {
      return pathToFileURL(resolved).href;
    }
  }

  if (!options.baseDir) {
    return specifier;
  }

  return resolveFromBaseDir(specifier, options.baseDir, cache) ?? specifier;
};

export const extractSymbolAttributes = (svgMarkup: string): string => {
  const openingAttributes = SVG_OPEN_RE.exec(svgMarkup)?.[1];
  if (!openingAttributes) {
    return '';
  }

  const attributes: string[] = [];

  for (const [, name, value] of openingAttributes.matchAll(SVG_ATTR_RE)) {
    if (OMITTED_SVG_ATTRIBUTES.has(name)) {
      continue;
    }
    attributes.push(`${name}=${value}`);
  }

  return attributes.join(' ');
};

const pickExport = (
  moduleExports: Record<string, unknown>,
  exportName: string,
): unknown => {
  if (exportName === 'default') {
    return moduleExports.default;
  }
  const defaultExport = moduleExports.default;
  const nestedExport =
    defaultExport && typeof defaultExport === 'object'
      ? (defaultExport as Record<string, unknown>)[exportName]
      : undefined;
  return moduleExports[exportName] ?? nestedExport ?? defaultExport;
};

const unwrapNestedDefaultExport = (value: unknown): unknown => {
  if (!value || typeof value !== 'object' || !('default' in value)) {
    return value;
  }

  if ('$$typeof' in value) {
    return value;
  }

  return (value as { default: unknown }).default;
};

export const isRenderableComponent = (
  value: unknown,
): value is ComponentType<Record<string, unknown>> => {
  if (typeof value === 'function') {
    return true;
  }

  if (!value || typeof value !== 'object') {
    return false;
  }

  const maybeExoticComponent = value as Record<string, unknown>;
  return '$$typeof' in maybeExoticComponent;
};

type FontAwesomeIconTuple = [
  width: number,
  height: number,
  ligatures: unknown,
  unicode: string,
  svgPathData: string | string[],
];

type FontAwesomeIconDefinition = {
  icon: FontAwesomeIconTuple;
};

type HugeiconsIconElement = readonly [
  tag: string,
  attributes: Readonly<Record<string, string | number>>,
];

type HugeiconsIconDefinition = readonly HugeiconsIconElement[];

export const isFontAwesomeIconDefinition = (
  value: unknown,
): value is FontAwesomeIconDefinition => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const icon = (value as { icon?: unknown }).icon;
  if (!Array.isArray(icon) || icon.length < 5) {
    return false;
  }

  return typeof icon[0] === 'number' && typeof icon[1] === 'number';
};

export const isHugeiconsIconDefinition = (
  value: unknown,
): value is HugeiconsIconDefinition => {
  if (!Array.isArray(value)) {
    return false;
  }

  return value.every((item) => {
    if (!Array.isArray(item) || item.length < 2) {
      return false;
    }

    return typeof item[0] === 'string' && typeof item[1] === 'object';
  });
};

const renderFontAwesomeIconDefinition = (
  iconDefinition: FontAwesomeIconDefinition,
): RenderedIcon => {
  const [width, height, , , svgPathData] = iconDefinition.icon;
  const paths = Array.isArray(svgPathData) ? svgPathData : [svgPathData];
  const symbolBody = paths.map((d) => `<path d="${d}"/>`).join('');

  return {
    symbolBody,
    viewBox: `0 0 ${width} ${height}`,
    symbolAttributes: '',
  };
};

const renderHugeiconsIconDefinition = (
  iconDefinition: HugeiconsIconDefinition,
): RenderedIcon => {
  const children = [...iconDefinition]
    .sort(([, a], [, b]) => {
      const hasOpacityA = a.opacity !== undefined;
      const hasOpacityB = b.opacity !== undefined;
      return hasOpacityB ? 1 : hasOpacityA ? -1 : 0;
    })
    .map(([tag, attributes]) => {
      const { key, ...rest } = attributes;
      return createElement(tag, { ...rest, key });
    });

  const svgMarkup = renderToStaticMarkup(
    createElement(
      'svg',
      {
        xmlns: 'http://www.w3.org/2000/svg',
        viewBox: '0 0 24 24',
        fill: 'none',
        color: 'currentColor',
      },
      children,
    ),
  );
  const svgInner = SVG_INNER_RE.exec(svgMarkup)?.[1];

  if (!svgInner) {
    throw new Error(
      '[react-icons-sprite] Unable to extract SVG content for Hugeicons icon.',
    );
  }

  return {
    symbolBody: svgInner,
    viewBox: '0 0 24 24',
    symbolAttributes: extractSymbolAttributes(svgMarkup),
  };
};

const renderIconWithCache = async (
  pack: string,
  exportName: string,
  options: RenderIconOptions,
  cache: ResolutionCache,
): Promise<RenderedIcon> => {
  let packageRoot: string | null = null;
  let packageInfo: PackageInfo | undefined;
  const packageName = parsePackageSpecifier(pack)?.packageName ?? pack;
  if (!options.importPath && hasVersionedIconResolver(pack)) {
    const baseDir = options.baseDir ?? process.cwd();
    const importerDir = options.importer
      ? path.dirname(options.importer.split('?', 1)[0])
      : baseDir;
    packageRoot =
      findPackageRoot(packageName, importerDir, cache) ??
      findPackageRoot(packageName, baseDir, cache);
    if (packageRoot) {
      packageInfo = readPackageInfo(packageRoot, packageName, cache);
    }
  }

  const importPath =
    options.importPath ?? packageInfo?.resolveImport(pack, exportName) ?? pack;
  let specifier = importPath;
  let packageUrl: string | null = null;
  if (packageRoot && packageInfo) {
    const subpath = parsePackageSpecifier(importPath)?.subpath ?? '.';
    packageUrl = resolvePackageUrl(packageRoot, subpath, packageInfo, cache);
    if (!packageUrl) {
      specifier = path.join(
        packageRoot,
        subpath === '.' ? 'index.js' : subpath,
      );
    }
  }
  if (
    !packageUrl &&
    pack === 'lucide-react' &&
    packageRoot &&
    importPath.startsWith(`${pack}/`) &&
    !fileExists(specifier, cache)
  ) {
    // Renamed icons and unusual spellings are still exported by the entry module.
    specifier = path.join(
      packageRoot,
      `dist/esm/lucide-react${path.extname(specifier)}`,
    );
  }
  const resolvedSpecifier =
    packageUrl ?? resolveImportSpecifier(specifier, options, cache);
  let pendingImport = options.importPath
    ? undefined
    : cache.loadModule?.(resolvedSpecifier, pack, exportName);
  pendingImport ??= cache.imports.get(resolvedSpecifier);
  if (!pendingImport) {
    pendingImport = import(resolvedSpecifier) as Promise<
      Record<string, unknown>
    >;
    cache.imports.set(resolvedSpecifier, pendingImport);
  }
  const imported = await pendingImport;
  const iconComponent = unwrapNestedDefaultExport(
    pickExport(
      imported,
      exportName === 'default' &&
        imported.default === undefined &&
        packageRoot &&
        importPath !== pack &&
        pack !== packageName
        ? (pack.split('/').at(-1) ?? exportName)
        : exportName,
    ),
  );

  if (isFontAwesomeIconDefinition(iconComponent)) {
    return renderFontAwesomeIconDefinition(iconComponent);
  }

  if (isHugeiconsIconDefinition(iconComponent)) {
    return renderHugeiconsIconDefinition(iconComponent);
  }

  if (!isRenderableComponent(iconComponent)) {
    throw new Error(
      `[react-icons-sprite] Unable to render icon "${exportName}" from "${pack}". ` +
        'Expected a React component export.',
    );
  }

  const svgMarkup = renderToStaticMarkup(
    createElement(iconComponent as ComponentType<Record<string, unknown>>),
  );

  const svgInner = SVG_INNER_RE.exec(svgMarkup)?.[1];
  if (!svgInner) {
    throw new Error(
      `[react-icons-sprite] Unable to extract SVG content for "${exportName}" from "${pack}".`,
    );
  }

  const viewBox = VIEWBOX_RE.exec(svgMarkup)?.[1] ?? '0 0 24 24';
  const symbolAttributes = extractSymbolAttributes(svgMarkup);

  return {
    symbolBody: svgInner,
    viewBox,
    symbolAttributes,
  };
};

// Share resolution work within a sprite build; each new build starts fresh.
export const createIconRenderer = (loadModule?: IconModuleLoader) => {
  const cache: ResolutionCache = {
    loadModule,
    roots: new Map(),
    packages: new Map(),
    files: new Map(),
    imports: new Map(),
  };
  return (pack: string, exportName: string, options: RenderIconOptions = {}) =>
    renderIconWithCache(pack, exportName, options, cache);
};

export const renderIcon = (
  pack: string,
  exportName: string,
  options: RenderIconOptions = {},
): Promise<RenderedIcon> => createIconRenderer()(pack, exportName, options);
