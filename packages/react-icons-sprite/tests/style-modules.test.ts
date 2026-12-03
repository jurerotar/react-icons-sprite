import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeEach, expect, test, vi } from 'vitest';
import { createStyleModuleLoader } from '../src/vite/load-style-modules';

vi.mock('vite', () => ({ build: vi.fn(), version: '8.3.7' }));
const root = mkdtempSync(path.join(tmpdir(), 'sprite-style-loader-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => vi.mocked(build).mockReset());
const icons = [
  { pack: '@mui/icons-material', exportName: 'Alarm' },
  { pack: '@fluentui/react-icons', exportName: 'Add24Regular' },
];
const muiPath = path.join(root, 'Alarm.mjs');
const fluentPath = path.join(
  root,
  'node_modules/@fluentui/react-icons/lib-cjs/atoms/svg/add.cjs',
);
const fluentEsm = path.join(
  root,
  'node_modules/@fluentui/react-icons/lib/atoms/svg/add.js',
);
mkdirSync(path.dirname(fluentPath), { recursive: true });
mkdirSync(path.dirname(fluentEsm), { recursive: true });
writeFileSync(muiPath, "export default 'native-mui';");
writeFileSync(fluentPath, "exports.Add24Regular = 'native-fluent';");
writeFileSync(fluentEsm, "export const Add24Regular = 'esm-fluent';");
const muiUrl = pathToFileURL(muiPath).href;
const fluentUrl = pathToFileURL(fluentPath).href;
const load = () => createStyleModuleLoader(root, 'production', icons)!;
const result = (code: string) =>
  ({ output: [{ type: 'chunk', code }] }) as unknown as Awaited<
    ReturnType<typeof build>
  >;

test('combines both libraries in one build and deduplicates repeated requests', async () => {
  vi.mocked(build).mockResolvedValue(
    result("exports.i0='bundled-mui'; exports.i1='bundled-fluent';"),
  );
  const loader = load();
  const mui = loader(muiUrl, icons[0].pack, 'Alarm');
  expect(loader(muiUrl, icons[0].pack, 'Alarm')).toBe(mui);
  const fluent = loader(fluentUrl, icons[1].pack, 'Add24Regular');
  const modules = await Promise.all([mui, fluent]);
  expect(modules[0]?.default).toBe('bundled-mui');
  expect(modules[1]?.Add24Regular).toBe('bundled-fluent');
  expect(build).toHaveBeenCalledTimes(1);
});

test('evaluates each build in a fresh disposable scope without a generated-module cache', async () => {
  vi.mocked(build).mockResolvedValue(
    result('exports.i0 = {}; exports.i1 = {};'),
  );
  const first = load();
  const second = load();
  const modules = await Promise.all([
    first(muiUrl, icons[0].pack, 'Alarm'),
    first(fluentUrl, icons[1].pack, 'Add24Regular'),
    second(muiUrl, icons[0].pack, 'Alarm'),
    second(fluentUrl, icons[1].pack, 'Add24Regular'),
  ]);
  expect(modules[0]?.default).not.toBe(modules[2]?.default);
  expect(build).toHaveBeenCalledTimes(2);
});

test.each(
  [
    icons.slice(0, 1),
    icons.slice(1),
    icons.map((icon) => ({ ...icon, importPath: 'custom.mjs' })),
  ].map((collected) => ({ collected })),
)(
  'avoids bundler overhead when the collected icons do not use both built-in libraries',
  ({ collected }) => {
    expect(
      createStyleModuleLoader(root, 'production', collected),
    ).toBeUndefined();
    expect(build).not.toHaveBeenCalled();
  },
);

test('uses native imports when only one eligible module actually requests loading', async () => {
  const module = await load()(muiUrl, icons[0].pack, 'Alarm');
  expect(module?.default).toBe('native-mui');
  expect(build).not.toHaveBeenCalled();
});

test('falls back to native imports when bundling fails', async () => {
  vi.mocked(build).mockRejectedValueOnce(
    new Error('Unsupported dependency graph'),
  );
  const loader = load();
  const [mui, fluent] = await Promise.all([
    loader(muiUrl, icons[0].pack, 'Alarm'),
    loader(fluentUrl, icons[1].pack, 'Add24Regular'),
  ]);
  expect(mui?.default).toBe('native-mui');
  expect(fluent?.Add24Regular).toBe('native-fluent');
});

test('rejects extra assets before evaluating the bundle', async () => {
  const output = {
    output: [
      { type: 'chunk', code: "throw new Error('Must not evaluate');" },
      { type: 'asset', fileName: 'extra.css', source: '' },
    ],
  } as unknown as Awaited<ReturnType<typeof build>>;
  vi.mocked(build).mockResolvedValue(output);
  const loader = load();
  const [mui, fluent] = await Promise.all([
    loader(muiUrl, icons[0].pack, 'Alarm'),
    loader(fluentUrl, icons[1].pack, 'Add24Regular'),
  ]);
  expect(mui?.default).toBe('native-mui');
  expect(fluent?.Add24Regular).toBe('native-fluent');
});

test('leaves unsupported modules on the native renderer path', () => {
  const loader = load();
  expect(loader(muiUrl, 'custom-icons', 'Alarm')).toBeUndefined();
  expect(
    loader('data:text/javascript,export default 1', icons[0].pack, 'Alarm'),
  ).toBeUndefined();
  expect(
    loader(
      pathToFileURL(path.join(root, 'lib-cjs/atoms/svg/missing.cjs')).href,
      icons[1].pack,
      'Missing24Regular',
    ),
  ).toBeUndefined();
  expect(build).not.toHaveBeenCalled();
});
