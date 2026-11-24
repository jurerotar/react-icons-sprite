import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fixed sample: 100 Lucide, 100 Font Awesome, and 100 Material icons.
// Thirty modules, three uses per icon, including a component passed as a prop.
export const prepareBenchmarkFixture = () => {
  const root = path.resolve('profiles.local/perf-project');
  const packs = JSON.parse(
    readFileSync(new URL('./fixtures/300-icons.json', import.meta.url), 'utf8'),
  );
  const icons = Object.entries(packs).flatMap(([pack, names]) =>
    names.map((name) => ({ pack, name })),
  );
  mkdirSync(root, { recursive: true });
  const modules = [];
  for (let offset = 0; offset < icons.length; offset += 10) {
    const group = icons.slice(offset, offset + 10);
    const module = `Group${offset / 10}`;
    modules.push(module);
    writeFileSync(
      path.join(root, `${module}.tsx`),
      [
        ...group.map(
          ({ pack, name }, index) =>
            `import { ${name} as I${index} } from '${pack}';`,
        ),
        'const Slot = ({ icon: Icon }) => <Icon aria-hidden="true" />;',
        `export default function ${module}() { return <section>`,
        ...group.map(
          ({ name }, index) =>
            `<div><span>${name}</span><I${index} /><I${index} /><Slot icon={I${index}} /></div>`,
        ),
        '</section>; }',
      ].join('\n'),
    );
  }
  writeFileSync(
    path.join(root, 'main.tsx'),
    [
      "import { createRoot } from 'react-dom/client';",
      ...modules.map((name) => `import ${name} from './${name}';`),
      `createRoot(document.getElementById('root')).render(<main><h1>300 seeded random icons</h1>${modules.map((name) => `<${name} />`).join('')}</main>);`,
    ].join('\n'),
  );
  writeFileSync(
    path.join(root, 'index.html'),
    '<!doctype html><html><head><title>Icon performance fixture</title></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>',
  );
  writeFileSync(path.join(root, 'icons.json'), JSON.stringify(icons, null, 2));
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  prepareBenchmarkFixture();
}
