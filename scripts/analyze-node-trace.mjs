import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// node scripts/analyze-node-trace.mjs profiles.local/demo-maps
const directory = path.resolve(process.argv[2] ?? 'profiles.local/demo-maps');
const profile = JSON.parse(
  await readFile(path.join(directory, 'build.cpuprofile'), 'utf8'),
);
const hooks = JSON.parse(
  await readFile(path.join(directory, 'hooks.json'), 'utf8'),
);
const trace = JSON.parse(
  await readFile(path.join(directory, 'node-events.trace.json'), 'utf8'),
);
const compiledScripts = JSON.parse(
  await readFile(path.join(directory, 'compiled-scripts.json'), 'utf8'),
);
const scriptPackages = new Map();
for (const url of compiledScripts) {
  const name = url.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1];
  if (name) {
    scriptPackages.set(name, (scriptPackages.get(name) ?? 0) + 1);
  }
}
const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
const parents = new Map(
  profile.nodes.flatMap((node) =>
    (node.children ?? []).map((child) => [child, node.id]),
  ),
);
const self = new Map();
const inclusive = new Map();
const groups = new Map();
const rules = [
  ['React server rendering', (frame) => /react-dom-server/.test(frame.url)],
  [
    'Icon source transforms',
    (frame) =>
      /^(transformModule|analyzeModule|parseModule|hasPossibleIconSource)$/.test(
        frame.functionName,
      ),
  ],
  [
    'Module loading/compilation',
    (frame) =>
      /compileSourceTextModule|compileFunction|internalCompileFunction|loadAndTranslate|ModuleLoader|#asyncInstantiate|#link/.test(
        frame.functionName,
      ) || /node:internal\/modules/.test(frame.url),
  ],
  [
    'Filesystem',
    (frame) =>
      /^(readFileSync|statSync|existsSync|openSync|readSync|lstatSync|realpathSync)$/.test(
        frame.functionName,
      ),
  ],
  [
    'Icon resolution/sprite assembly',
    (frame) =>
      /^(renderIconWithCache|resolveFileCandidate|findPackageRoot|readPackageInfo|buildSprite)$/.test(
        frame.functionName,
      ),
  ],
  [
    'Sourcemaps',
    (frame) =>
      /^(generateMap|_generateMappings|addUneditedChunk)$/.test(
        frame.functionName,
      ) || /sourcemap-codec/.test(frame.url),
  ],
];
let sampledUs = 0;
let sampleTimeUs = profile.startTime;
for (const [index, id] of profile.samples.entries()) {
  const duration = profile.timeDeltas[index] ?? 0;
  sampleTimeUs += duration;
  if (sampleTimeUs < hooks.startUs || sampleTimeUs > hooks.endUs) {
    continue;
  }
  sampledUs += duration;
  self.set(id, (self.get(id) ?? 0) + duration);
  let current = id;
  let group;
  while (current !== undefined) {
    const frame = nodes.get(current).callFrame;
    group ??= rules.find(([, matches]) => matches(frame))?.[0];
    inclusive.set(current, (inclusive.get(current) ?? 0) + duration);
    current = parents.get(current);
  }
  group ??=
    nodes.get(id).callFrame.functionName === '(idle)'
      ? 'Idle/native/async wait'
      : 'Other JavaScript/runtime';
  groups.set(group, (groups.get(group) ?? 0) + duration);
}
const ranked = (times) =>
  [...times]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 35)
    .map(([id, us]) => {
      const frame = nodes.get(id).callFrame;
      return {
        function: frame.functionName || '(anonymous)',
        ms: us / 1000,
        url: frame.url,
        line: frame.lineNumber + 1,
      };
    });
const stacks = new Map();
const fsEvents = new Map();
for (const event of trace.traceEvents) {
  if (event.ts < hooks.startUs || event.ts > hooks.endUs) {
    continue;
  }
  const key = `${event.pid}:${event.tid}`;
  if (event.ph === 'B') {
    const stack = stacks.get(key) ?? [];
    stack.push(event);
    stacks.set(key, stack);
  } else if (event.ph === 'E') {
    const begin = stacks.get(key)?.pop();
    if (begin && /fs\.sync/.test(begin.cat)) {
      const row = fsEvents.get(begin.name) ?? {
        name: begin.name,
        calls: 0,
        ms: 0,
      };
      row.calls++;
      row.ms += (event.ts - begin.ts) / 1000;
      fsEvents.set(begin.name, row);
    }
  }
}
const summary = {
  target: hooks.target,
  versions: { node: hooks.node, vite: hooks.vite, rolldown: hooks.rolldown },
  buildMs: hooks.buildMs,
  sampledMs: sampledUs / 1000,
  compiledScripts: compiledScripts.length,
  compiledScriptPackages: [...scriptPackages]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count })),
  method:
    'CPU groups classify samples by the nearest matching frame. Inclusive times overlap and are not additive. Idle/native/async wait does not identify native CPU hot spots. Filesystem events are filtered to the build window.',
  cpuGroups: [...groups]
    .sort((a, b) => b[1] - a[1])
    .map(([name, us]) => ({ name, ms: us / 1000 })),
  self: ranked(self),
  inclusive: ranked(inclusive),
  hookTotals: hooks.hooks,
  slowTransforms: JSON.parse(
    await readFile(path.join(directory, 'plugin-hooks.trace.json'), 'utf8'),
  )
    .traceEvents.filter(
      (event) => event.name === 'vite-plugin-react-icons-sprite:transform',
    )
    .sort((a, b) => b.dur - a.dur)
    .slice(0, 15)
    .map((event) => ({ id: event.args.id, ms: event.dur / 1000 })),
  filesystem: [...fsEvents.values()].sort((a, b) => b.ms - a.ms),
};
await writeFile(
  path.join(directory, 'analysis.json'),
  `${JSON.stringify(summary, null, 2)}\n`,
);
// Export sampled call stacks as nested duration events alongside Node and plugin
// events. These intervals approximate sampled stacks, not exact function calls.
const pluginTrace = JSON.parse(
  await readFile(path.join(directory, 'plugin-hooks.trace.json'), 'utf8'),
).traceEvents;
const pid = pluginTrace[0]?.pid ?? 1;
const cpuEvents = [];
let active = [];
let clock = profile.startTime;
let lastEnd = hooks.startUs;
const closeFrame = (frame, end) => {
  const call = nodes.get(frame.id).callFrame;
  cpuEvents.push({
    name: call.functionName || '(anonymous)',
    cat: 'cpu.samples',
    ph: 'X',
    ts: frame.start,
    dur: end - frame.start,
    pid,
    tid: 99901,
    args: {
      url: call.url,
      line: call.lineNumber + 1,
      column: call.columnNumber + 1,
    },
  });
};
for (const [index, id] of profile.samples.entries()) {
  const start = Math.max(clock, hooks.startUs);
  clock += profile.timeDeltas[index] ?? 0;
  const end = Math.min(clock, hooks.endUs);
  if (end <= start) {
    continue;
  }
  const stack = [];
  for (
    let current = id;
    current !== undefined;
    current = parents.get(current)
  ) {
    if (nodes.get(current).callFrame.functionName !== '(root)') {
      stack.unshift(current);
    }
  }
  let common = 0;
  while (
    common < active.length &&
    common < stack.length &&
    active[common].id === stack[common]
  ) {
    common++;
  }
  for (let depth = active.length - 1; depth >= common; depth--) {
    closeFrame(active[depth], start);
  }
  active = active.slice(0, common);
  for (const frame of stack.slice(common)) {
    active.push({ id: frame, start });
  }
  lastEnd = end;
}
for (let depth = active.length - 1; depth >= 0; depth--) {
  closeFrame(active[depth], lastEnd);
}
await writeFile(
  path.join(directory, 'call-trace.json'),
  JSON.stringify({
    traceEvents: [
      ...trace.traceEvents,
      ...pluginTrace,
      ...cpuEvents,
      {
        name: 'thread_name',
        ph: 'M',
        pid,
        tid: 99901,
        args: { name: 'Sampled JS call stacks' },
      },
      {
        name: 'thread_name',
        ph: 'M',
        pid,
        tid: 1,
        args: { name: 'Plugin hook wall time' },
      },
    ].sort(
      (a, b) => (a.ts ?? -1) - (b.ts ?? -1) || (b.dur ?? 0) - (a.dur ?? 0),
    ),
  }),
);
process.stdout.write(
  `${JSON.stringify({ ...summary, self: summary.self.slice(0, 15), inclusive: summary.inclusive.slice(0, 10), hookTotals: summary.hookTotals.slice(0, 10) }, null, 2)}\n`,
);
