import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const prepareStylingFixtures = () => {
  const mui = [
    'Alarm',
    'AccessAlarm',
    'Settings',
    'Home',
    'Search',
    'Menu',
    'Close',
    'Check',
    'Delete',
    'Favorite',
  ].map((name) => ({ pack: '@mui/icons-material', name }));
  const fluent = [
    'Add24Regular',
    'Add20Filled',
    'ArrowLeft24Regular',
    'ArrowRight24Filled',
    'Alert24Regular',
    'Search24Regular',
    'Home24Regular',
    'Settings24Regular',
    'Delete24Regular',
    'Heart24Filled',
  ].map((name) => ({ pack: '@fluentui/react-icons', name }));
  const largeMui = readdirSync('node_modules/@mui/icons-material')
    .filter((name) => /^[A-Z][\w]*\.mjs$/.test(name))
    .toSorted()
    .slice(0, 100)
    .map((name) => ({ pack: '@mui/icons-material', name: name.slice(0, -4) }));
  const largeFluent = [];
  const atomRoot = 'node_modules/@fluentui/react-icons/lib/atoms/svg';
  for (const file of readdirSync(atomRoot)
    .filter((name) => name.endsWith('.js'))
    .toSorted()) {
    const name = readFileSync(path.join(atomRoot, file), 'utf8').match(
      /^export const ([\w$]+)\s*=/m,
    )?.[1];
    if (!name) {
      continue;
    }
    const stem = name
      .replace(
        /(?:12|16|20|24|28|32|48)?(?:Regular|Filled|Light|Resizable|Color)$/,
        '',
      )
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();
    if (
      file === `${stem}.js` &&
      existsSync(
        `node_modules/@fluentui/react-icons/lib-cjs/atoms/svg/${stem}.cjs`,
      )
    ) {
      largeFluent.push({ pack: '@fluentui/react-icons', name });
      if (largeFluent.length === 100) {
        break;
      }
    }
  }
  for (const [fixture, icons] of Object.entries({
    'mixed-styles': [...mui, ...fluent],
    'mui-only': mui,
    'fluent-only': fluent,
    'large-styles': [...largeMui, ...largeFluent],
  })) {
    const root = path.resolve('profiles.local', fixture);
    mkdirSync(root, { recursive: true });
    writeFileSync(
      path.join(root, 'main.tsx'),
      [
        "import {createRoot} from 'react-dom/client';",
        ...icons.map(
          ({ pack, name }, index) =>
            `import {${name} as I${index}} from '${pack}';`,
        ),
        `createRoot(document.getElementById('root')).render(<main>${icons.map((_, index) => `<I${index} />`).join('')}</main>);`,
      ].join('\n'),
    );
    writeFileSync(
      path.join(root, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>',
    );
  }
};
