import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test } from 'vitest';
import { fastFilter } from '../src/transform/fast-filter';
import { transformModule } from '../src/transform/transform-module';

test.each(['important', 'imported', 'preimport', '_import', 'importIcons'])(
  'rejects import-like text without an import keyword: %s',
  (text) => {
    expect(
      fastFilter(`const style = "${text}\\n"; if (value < limit) {}`),
    ).toBe(false);
  },
);

test.each([
  'import{Circle}from"lucide-react";',
  'import/* comment */{Circle}from"lucide-react";',
  'import\n{Circle}\nfrom\n"lucide-react";',
  '/* prefix */import {Circle} from "lucide\\u002dreact";',
  'import {Circle} from /* comment */ "lucide-react";',
])('preserves a real import through the fast filter: %s', (declaration) => {
  const input = `${declaration}\nexport const Icon = () => <Circle />;`;
  const used: string[] = [];
  expect(fastFilter(input)).toBe(true);
  const transformed = transformModule(input, 'Example.tsx', (pack, name) => {
    used.push(`${pack}:${name}`);
  });
  expect(transformed.anyReplacements).toBe(true);
  expect(transformed.code).toContain('ri-lucide-react-Circle');
  expect(used).toEqual(['lucide-react:Circle']);
});

test('rejects the React DOM production runtime that previously triggered parsing', () => {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve('react-dom/package.json'));
  const code = readFileSync(
    path.join(root, 'cjs/react-dom-client.production.js'),
    'utf8',
  );
  expect(code.includes('<')).toBe(true);
  expect(code.includes('import')).toBe(true);
  expect(fastFilter(code)).toBe(false);
});
