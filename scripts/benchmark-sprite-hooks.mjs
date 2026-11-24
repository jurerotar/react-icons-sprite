import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

const [scenario, count = '15'] = process.argv.slice(2);
const pairs = Number(count);
assert.ok(
  Number.isInteger(pairs) && pairs > 0,
  'Specify a positive pair count',
);
assert.ok(
  scenario === 'resolution-cache' || scenario === 'chunk-replacement',
  'Choose resolution-cache or chunk-replacement',
);
// Match Vite builds by selecting production before importing React and Vite.
process.env.NODE_ENV = 'production';

const directory = new URL(`../profiles.local/${scenario}/`, import.meta.url);
const plugins = await Promise.all(
  ['before', 'after'].map(async (variant) => {
    const { reactIconsSprite } = await import(
      new URL(`${variant}/plugin.mjs`, directory)
    );
    return reactIconsSprite;
  }),
);
const root = process.cwd();

const createSpriteRun = (makePlugin) => {
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/300-icons.json', import.meta.url), 'utf8'),
  );
  // Use the 200 icons that share two React Icons package entry points.
  const packs = Object.entries(fixture).filter(([source]) =>
    source.startsWith('react-icons/'),
  );
  const imports = packs.map(
    ([source, names]) => `import { ${names.join(', ')} } from '${source}';`,
  );
  const icons = packs.flatMap(([, names]) =>
    names.map((name) => `<${name} />`),
  );
  const code = `${imports.join('\n')}\nexport const icons = <>${icons.join('')}</>;`;
  return async () => {
    const plugin = makePlugin();
    plugin.configResolved({ root, base: '/', mode: 'production' });
    await plugin.transform.handler(code, `${root}/bench.tsx`);
    let source;
    const start = performance.now();
    await plugin.renderStart.call({
      emitFile: (asset) => {
        source = asset.source;
      },
    });
    return { source, elapsed: performance.now() - start };
  };
};

const createChunkRun = async (makePlugin, references) => {
  const plugin = makePlugin({ outputDir: "icons'`$" });
  plugin.configResolved({ root, base: '/', mode: 'production' });
  await plugin.renderStart.call({ emitFile: () => {} });
  const marker = '"__SPRITE_URL_PLACEHOLDER__#icon";';
  const padding = 'globalThis.addEventListener("load", () => {});';
  const segment = padding.repeat(
    Math.floor(230_400 / references / padding.length),
  );
  const code = (segment + marker).repeat(references);
  return async () => {
    const start = performance.now();
    const result = await plugin.renderChunk.handler(
      code,
      {},
      { sourcemap: false },
    );
    const elapsed = performance.now() - start;
    assert.equal(result.map, null);
    return { source: result.code, elapsed };
  };
};

const workloads =
  scenario === 'resolution-cache'
    ? [{ name: '200 icons, warm module cache', iterations: 10 }]
    : [1, 1000].map((references) => ({
        name: `${references} URL references, no sourcemaps`,
        iterations: 40,
        references,
      }));
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const results = [];
for (const { name, iterations, references } of workloads) {
  const runs = await Promise.all(
    plugins.map((makePlugin) =>
      references
        ? createChunkRun(makePlugin, references)
        : createSpriteRun(makePlugin),
    ),
  );
  const expected = (await runs[0]()).source;
  assert.equal((await runs[1]()).source, expected);
  if (scenario === 'resolution-cache') {
    assert.equal([...expected.matchAll(/<symbol /g)].length, 200);
  } else {
    assert.equal(expected.includes('__SPRITE_URL_PLACEHOLDER__'), false);
  }
  const samples = [[], []];
  // Discard three warmup pairs, then alternate the order of the two variants.
  for (let round = -3; round < pairs; round++) {
    for (const variant of round % 2 === 0 ? [0, 1] : [1, 0]) {
      let elapsed = 0;
      for (let iteration = 0; iteration < iterations; iteration++) {
        const result = await runs[variant]();
        elapsed += result.elapsed;
        assert.equal(result.source, expected);
      }
      if (round >= 0) {
        samples[variant].push(elapsed / iterations);
      }
    }
  }
  const [beforeMs, afterMs] = samples.map(median);
  results.push({
    name,
    beforeMs,
    afterMs,
    changePercent: (afterMs / beforeMs - 1) * 100,
    samples,
  });
}
const output = { node: process.version, pairs, results };
writeFileSync(
  new URL('hook-results.json', directory),
  `${JSON.stringify(output, null, 2)}\n`,
);
process.stdout.write(
  `${JSON.stringify(
    results.map(({ samples: _samples, ...row }) => row),
    null,
    2,
  )}\n`,
);
