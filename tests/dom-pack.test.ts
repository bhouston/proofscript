import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { contractFiles, loadLibraries, type Library } from '../packages/core/src/library.js';
import { compile, verify } from '../packages/core/src/verify.js';
import { webIdl } from './dom-idl.js';
import { dom } from './platforms.js';

const pack = 'dom';
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-dom-pack-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(source: string) {
  const file = join(dir, 'input.rts');
  writeFileSync(file, source);
  return verify([file], { compilerOptions: dom });
}

const sources = contractFiles(pack)
  .filter((file) => !basename(file).startsWith('webg'))
  .map((file) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true));
const libraries = loadLibraries(sources);
const flag: Domain = { boolean: true, integer: false, min: 0, max: 1, nan: false };
const fields = [...libraries].flatMap(([type, lib]) =>
  [...lib.fields].map(([name, info]) => ({ type, name, id: type + '.' + name, ...domain(info) })),
);

interface Domain {
  boolean?: true;
  integer: boolean;
  min: number;
  max: number;
  nan: boolean;
}
function domain(info: { sort: string; range?: { min: number; max: number }; refinement?: string }): Domain {
  if (info.sort === 'boolean') return flag;
  if (info.range) return { integer: true, ...info.range, nan: false };
  if (info.refinement === 'NormalizedFloat') return { integer: false, min: 0, max: 1, nan: false };
  if (info.refinement === 'FiniteNumber')
    return { integer: false, min: -Number.MAX_VALUE, max: Number.MAX_VALUE, nan: false };
  return { integer: false, min: -Infinity, max: Infinity, nan: true };
}

// 64-bit integers are limited to the safe integers, as the README states.
const finite = { integer: false, min: -Number.MAX_VALUE, max: Number.MAX_VALUE, nan: false };
const idlDomains: Record<string, Domain> = {
  short: { integer: true, min: -32768, max: 32767, nan: false },
  'unsigned short': { integer: true, min: 0, max: 65535, nan: false },
  long: { integer: true, min: -2147483648, max: 2147483647, nan: false },
  'unsigned long': { integer: true, min: 0, max: 4294967295, nan: false },
  'long long': { integer: true, min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, nan: false },
  'unsigned long long': { integer: true, min: 0, max: Number.MAX_SAFE_INTEGER, nan: false },
  float: finite,
  double: finite,
  boolean: flag,
  'unrestricted double': { integer: false, min: -Infinity, max: Infinity, nan: true },
};

// Ranges smaller than the Web IDL type, each with the specification text that guarantees it.
const html = 'https://html.spec.whatwg.org/multipage/';
const audio = 'https://webaudio.github.io/web-audio-api/';
const narrower: Record<string, string> = {
  'Event.eventPhase': 'https://dom.spec.whatwg.org/#dom-event-eventphase',
  // -1 without the attribute, otherwise a nonnegative long.
  'HTMLInputElement.maxLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLInputElement.minLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLTextAreaElement.maxLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLTextAreaElement.minLength': html + 'common-dom-interfaces.html#limited-to-only-non-negative-numbers',
  'HTMLInputElement.size': html + 'input.html#attr-input-size',
  'HTMLTextAreaElement.cols': html + 'form-elements.html#attr-textarea-cols',
  'HTMLTextAreaElement.rows': html + 'form-elements.html#attr-textarea-rows',
  'HTMLSelectElement.selectedIndex': html + 'form-elements.html#dom-select-selectedindex',
  'HTMLOptionsCollection.selectedIndex': html + 'common-dom-interfaces.html#dom-htmloptionscollection-selectedindex',
  'HTMLOptionElement.index': html + 'form-elements.html#dom-option-index',
  'HTMLTableRowElement.rowIndex': html + 'tables.html#dom-tr-rowindex',
  'HTMLTableRowElement.sectionRowIndex': html + 'tables.html#dom-tr-sectionrowindex',
  'HTMLTableCellElement.cellIndex': html + 'tables.html#dom-tdth-cellindex',
  'HTMLTableCellElement.colSpan': html + 'tables.html#attr-tdth-colspan',
  'HTMLTableCellElement.rowSpan': html + 'tables.html#attr-tdth-rowspan',
  'HTMLTableColElement.span': html + 'tables.html#attr-col-span',
  'HTMLMediaElement.volume': html + 'media.html#dom-media-volume',
  'HTMLAudioElement.volume': html + 'media.html#dom-media-volume',
  'HTMLMediaElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLAudioElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLVideoElement.readyState': html + 'media.html#dom-media-readystate',
  'HTMLMediaElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLAudioElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLVideoElement.networkState': html + 'media.html#dom-media-networkstate',
  'HTMLTrackElement.readyState': html + 'media.html#dom-track-readystate',
  'MediaError.code': html + 'media.html#dom-mediaerror-code',
  'Navigator.hardwareConcurrency': html + 'workers.html#dom-navigator-hardwareconcurrency',
  'EventSource.readyState': html + 'server-sent-events.html#dom-eventsource-readystate',
  'FileReader.readyState': 'https://w3c.github.io/FileAPI/#dom-filereader-readystate',
  'WebSocket.readyState': 'https://websockets.spec.whatwg.org/#dom-websocket-readystate',
  'XMLHttpRequest.readyState': 'https://xhr.spec.whatwg.org/#dom-xmlhttprequest-readystate',
  'GeolocationPositionError.code': 'https://w3c.github.io/geolocation/#dom-geolocationpositionerror-code',
  'GamepadButton.value': 'https://w3c.github.io/gamepad/ GamepadButton, value attribute',
  'AnalyserNode.fftSize': audio + '#dom-analysernode-fftsize',
  'AnalyserNode.frequencyBinCount': audio + '#dom-analysernode-frequencybincount',
  'AnalyserNode.smoothingTimeConstant': audio + '#dom-analysernode-smoothingtimeconstant',
  'PannerNode.coneOuterGain': audio + '#dom-pannernode-coneoutergain',
};

test('each field allows every value of its Web IDL type, unless the specification rules some out', () => {
  const checked = new Set<string>();
  const tight: string[] = [];
  for (const [type, groups] of Object.entries(webIdl)) {
    for (const [idl, names] of Object.entries(groups)) {
      for (const name of names.split(' ')) {
        const id = type + '.' + name;
        const field = fields.find((f) => f.id === id);
        expect(field, id).toBeDefined();
        checked.add(id);
        for (const part of idl.split(' / ')) {
          const value = Number(part.slice(1));
          const wide = part.startsWith('=') ? { integer: true, min: value, max: value, nan: false } : idlDomains[part]!;
          expect(wide, id + ' ' + part).toBeDefined();
          if (part.startsWith('=')) expect(field, id).toMatchObject(wide);
          expect(field!.boolean, id).toBe(wide.boolean);
          // An integer model of a fractional attribute would be wrong.
          if (!wide.integer) expect(field!.integer, id).toBe(false);
          if (field!.min > wide.min || field!.max < wide.max || (wide.nan && !field!.nan)) tight.push(id);
        }
      }
    }
  }
  expect(fields.map((f) => f.id).filter((id) => !checked.has(id))).toEqual([]);
  expect([...new Set(tight)].sort()).toEqual(Object.keys(narrower).sort());
});

test('fields, constants and methods agree with the DOM types of TypeScript', () => {
  // Assigning each constant to its literal type checks its value too.
  const lines: string[] = [];
  let count = 0;
  for (const [type, lib] of libraries) {
    for (const { name, min, max, integer, boolean } of fields.filter((f) => f.type === type)) {
      const result = boolean ? 'boolean' : integer && min === max ? min : 'number';
      lines.push(`export const v${count++} = (x: ${type}): ${result} => x.${name};`);
    }
    for (const [name, spec] of lib.external) {
      const args = spec.params.map((p) => (p.sort === 'boolean' ? 'true' : '1'));
      const result = spec.sort === 'void' || spec.sort === 'boolean' ? spec.sort : 'number';
      lines.push(`export const v${count++} = (x: ${type}): ${result} => x.${name}(${args.join(', ')});`);
    }
  }
  const file = join(dir, 'types.ts');
  writeFileSync(file, lines.join('\n'));
  const program = ts.createProgram([file], {
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: [],
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
  });
  const errors = ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  expect(errors).toEqual([]);
  expect(count).toBeGreaterThan(800);
});

// The strongest claim the declared domain supports, and one that is slightly too strong.
function claims({ boolean, integer, min, max, nan }: Domain, x: string) {
  if (boolean) return [`${x} === true || ${x} === false`, x];
  if (nan) return [`${x} === ${x} || !(${x} >= 0)`, `Number.isFinite(${x})`];
  if (integer) return [`${min} <= ${x} && ${x} <= ${max}`, min === max ? `${x} !== ${min}` : `${x} < ${max}`];
  if (max === 1) return [`0 <= ${x} && ${x} <= 1`, `${x} < 1`];
  return [`Number.isFinite(${x})`, `0 <= ${x}`];
}

describe('field domains reach the caller', () => {
  test.each(sources.map((s) => [basename(s.fileName), s] as const).filter(([, s]) => s.statements.length))(
    '%s',
    { timeout: 60_000 },
    async (_, source) => {
      const names = new Set(source.statements.map((s) => (s as ts.InterfaceDeclaration).name.text));
      const accepted: string[] = [];
      const code: string[] = [];
      let rejected = 0;
      for (const type of names) {
        const own = fields.filter((f) => f.type === type);
        // One conjunction covers the true claims of an interface.
        const good = own.map((f) => '(' + claims(f, 'x.' + f.name)[0] + ')').join(' && ');
        if (good) {
          accepted.push('good' + type);
          code.push(`function good${type}(x: ${type}): boolean ensures result; { return ${good}; }`);
        }
        for (const field of own)
          code.push(
            `function bad${rejected++}(x: ${type}): boolean ensures result; { return ${claims(field, 'x.' + field.name)[1]}; }`,
          );
      }
      const report = await check(code.join('\n'));
      expect(report.verified).toEqual(accepted);
      expect(report.diagnostics.map((d) => d.message)).toEqual(Array(rejected).fill('Postcondition failed'));
    },
  );
});

const nonnegative = new Set(['roundRect.radii', 'arc.radius', 'arcTo.radius', 'ellipse.radiusX', 'ellipse.radiusY']);
// The bundled pack states one rule per method. Each entry here is written out independently.
const preconditions: Record<string, { args: (receiver: string) => string; message: string }[]> = {
  start: [{ args: (x) => `${x}.length`, message: 'TimeRanges.start' }],
  end: [{ args: (x) => `${x}.length`, message: 'TimeRanges.end' }],
};

test('every method can be called, and its argument rules are enforced', { timeout: 60_000 }, async () => {
  const code: string[] = [];
  const accepted: string[] = [];
  const failures: string[] = [];
  for (const [type, lib] of libraries as Map<string, Library>) {
    for (const [method, spec] of lib.external) {
      const id = type + '_' + method;
      const args = spec.params.map((p): string => ({ boolean: 'true', number: '0' })[p.sort as string] ?? '0.5');
      const guard = preconditions[method] ? 'if (x.length === 0) return 0;' : '';
      accepted.push(id);
      code.push(`function ${id}(x: ${type}): int { ${guard} ${`x.${method}(${args.join(', ')});`} return 1; }`);
      const wrong = spec.params.flatMap((p, i) =>
        nonnegative.has(method + '.' + p.name)
          ? [args.with(i, '-1')]
          : preconditions[method]
            ? [['x.length'], ['-1']]
            : [],
      );
      for (const [i, list] of wrong.entries()) {
        code.push(`function ${id}_${i}(x: ${type}): int { x.${method}(${list.join(', ')}); return 1; }`);
        failures.push('Precondition failed calling ' + type + '.' + method);
      }
    }
  }
  // A result expression cannot be discarded.
  const source = code.join('\n').replace(/x\.(has\w+|isPoint\w+|now|start|end)\(/g, 'const r = x.$1(');
  const report = await check(source);
  expect(report.verified).toEqual(accepted);
  expect(report.diagnostics.map((d) => d.message)).toEqual(failures);
});

// Node implements some of these interfaces. mulberry32 with a fixed seed keeps the inputs repeatable.
let seed = 0x5eed;
function random() {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (n: number) => Math.floor(random() * n);
const doubles = [NaN, Infinity, -Infinity, -0, 0, 0.1, Number.MIN_VALUE, Number.MAX_VALUE, -1, 2 ** 53];

const instances: Record<string, (i: number) => object> = {
  Event: () => new Event('x', { cancelable: true, bubbles: true }),
  CloseEvent: (i) => new CloseEvent('close', { code: [0, 1, 1000, 4999, 65535][i % 5] }),
  Blob: () => new Blob(['x'.repeat(int(1000))]),
  File: (i) => new File(['x'.repeat(int(1000))], 'f', { lastModified: [0, -1, 1, int(2 ** 40)][i % 4] }),
  URLSearchParams: () => new URLSearchParams(Array.from({ length: int(20) }, (_, i) => ['k' + i, 'v'])),
  Response: (i) => (i === 0 ? Response.error() : new Response(null, { status: 200 + int(400) })),
  Performance: () => performance,
  PerformanceMark: (i) => performance.mark('m' + i, { startTime: random() * 1e6 }),
  PerformanceMeasure: (i) => performance.measure('x' + i, { start: random() * 1e6, end: random() * 1e6 }),
  PerformanceEntry: (i) => performance.mark('e' + i),
  Navigator: () => navigator,
  CountQueuingStrategy: (i) => new CountQueuingStrategy({ highWaterMark: doubles[i % doubles.length]! }),
  ByteLengthQueuingStrategy: (i) => new ByteLengthQueuingStrategy({ highWaterMark: doubles[i % doubles.length]! }),
  BroadcastChannel: (i) => new BroadcastChannel('rattlescript-' + i),
};

test('contracts hold for the classes that Node implements', () => {
  const checked: string[] = [];
  for (const [type, create] of Object.entries(instances)) {
    // Older Node versions lack CloseEvent.
    if (!(type in globalThis)) continue;
    const lib = libraries.get(type)!;
    for (let i = 0; i < 40; i++) {
      const object = create(i) as Record<string, unknown>;
      for (const field of fields.filter((f) => f.type === type)) {
        // Node leaves this browser-only field out.
        if (field.id === 'Navigator.maxTouchPoints') continue;
        // Node defines the constants on the constructor only.
        const value = (object[field.name] ?? (object.constructor as never)[field.name]) as number;
        checked.push(field.id);
        expect(typeof value, field.id).toBe(field.boolean ? 'boolean' : 'number');
        if (field.boolean) continue;
        if (field.integer) expect(Number.isSafeInteger(value), field.id).toBe(true);
        if (Number.isNaN(value)) expect(field.nan, field.id).toBe(true);
        else expect(field.min <= value && value <= field.max, field.id + ' ' + value).toBe(true);
      }
      for (const [method, spec] of lib.external) {
        const before = fields.filter((f) => f.type === type).map((f) => object[f.name]);
        const result = (object[method] as (...args: never[]) => unknown).call(object);
        checked.push(type + '.' + method);
        if (spec.sort === 'void') expect(result).toBeUndefined();
        else expect(Number.isFinite(result), type + '.' + method).toBe(true);
        // A call must not change a modeled field.
        expect(fields.filter((f) => f.type === type).map((f) => object[f.name])).toEqual(before);
      }
    }
  }
  // Every instance has at least one member to compare.
  expect(new Set(checked.map((id) => id.split('.')[0]))).toEqual(
    new Set(Object.keys(instances).filter((type) => type in globalThis)),
  );
  expect([WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED]).toEqual([0, 1, 2, 3]);
});

test('checks typical handlers, and finds the missing guards', async () => {
  const readme = readFileSync('packages/core/contracts/dom/README.md', 'utf8');
  const example = /```text\n(\/\/ Seconds of media[^]*?)```/.exec(readme)![1]!;
  const report = await check(`${example}
    export function wheelPixels(event: WheelEvent, lineHeight: float64): float64
      ensures event.deltaMode !== event.DOM_DELTA_PIXEL || result === event.deltaY;
    {
      event.preventDefault();
      return event.deltaMode === event.DOM_DELTA_LINE ? event.deltaY * lineHeight : event.deltaY;
    }
    function emptyRange(buffered: TimeRanges): float64 { return buffered.end(buffered.length - 1); }
    function corner(ctx: CanvasRenderingContext2D, r: float64): void { ctx.roundRect(0, 0, 10, 10, r); }
    function noLimit(area: HTMLTextAreaElement): int requires area.textLength <= area.maxLength + 1; ensures result >= 0;
    { return area.maxLength - area.textLength; }
    function twoSamples(p: Performance): boolean ensures result; { const a = p.now(); const b = p.now(); return a === b; }
  `);
  expect(report.verified).toEqual(['bufferedAhead', 'wheelPixels']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Precondition failed calling TimeRanges.end',
    'Precondition failed calling CanvasRenderingContext2D.roundRect',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});

// Each method in the pack, with the modeled or omitted fields of any object that a call can change.
// None of them runs script synchronously. A new method needs an entry here.
const changes: Record<string, string> = {
  preventDefault: 'defaultPrevented returnValue',
  stopPropagation: 'cancelBubble',
  stopImmediatePropagation: 'cancelBubble',
  restore:
    'imageSmoothingEnabled lineWidth miterLimit lineDashOffset shadowBlur shadowOffsetX shadowOffsetY globalAlpha',
  now: '',
  hasPointerCapture: '',
  isPointInPath: '',
  isPointInStroke: '',
  start: '',
  end: '',
  stop: 'readyState',
  close: '',
  disconnect: '',
};
const unchanging =
  'cancelAnimationFrame cancelIdleCallback clearInterval clearTimeout clearWatch arc arcTo beginPath bezierCurveTo ' +
  'clearRect clip closePath ellipse fill fillRect lineTo moveTo quadraticCurveTo rect resetTransform rotate roundRect ' +
  'save scale setTransform stroke strokeRect transform translate';
for (const method of unchanging.split(' ')) changes[method] = '';

test('no method in the pack changes a modeled field', () => {
  const methods = new Set([...libraries.values()].flatMap((lib) => [...lib.external.keys()]));
  expect([...methods].toSorted()).toEqual(Object.keys(changes).toSorted());
  for (const [method, names] of Object.entries(changes))
    for (const [type, lib] of libraries)
      // Only a track has a stop method, and only its own state changes.
      if (method === 'stop' ? type === 'MediaStreamTrack' : names)
        for (const name of names.split(' ')) expect(lib.fields.has(name), `${method} and ${type}.${name}`).toBe(false);
});

test('a field read before an await proves nothing after it', async () => {
  const body = '{ const before = e.checked; await null; return before === e.checked; }';
  const file = join(dir, 'async.ts');
  writeFileSync(
    file,
    `export async function declared(e: HTMLInputElement): Promise<boolean> ${body}
export const arrow = async (e: HTMLInputElement): Promise<boolean> => ${body};
/** @ensures true */
export async function contract(e: HTMLInputElement): Promise<boolean> ${body}
export function* generator(e: HTMLInputElement): Generator<boolean> ${body.replace('await null', 'yield before')}
/** @ensures result */
export function synchronous(e: HTMLInputElement): boolean ${body.replace(' await null;', '')}`,
  );
  const report = await verify([file], { compilerOptions: dom });
  expect(report.verified).toEqual(['synchronous']);
  expect(report.diagnostics.map((d) => d.line)).toEqual([1, 2, 4, 5]);
  const script = join(dir, 'async.js');
  writeFileSync(
    script,
    `export class Form {
  /** @param {HTMLInputElement} e @returns {Promise<boolean>}
   * @ensures true */
  async method(e) ${body}
}`,
  );
  for (const isolated of [false, true])
    expect((await verify([script], { compilerOptions: dom, isolated })).verified).toEqual([]);
});

test('boolean fields have either value, and those that can change during a call are left out', async () => {
  const report = await check(`
    export function counts(input: HTMLInputElement): int
      ensures (result === 1) === (input.checked && !input.disabled);
    { return input.checked && !input.disabled ? 1 : 0; }
    export function kept(event: KeyboardEvent): boolean
      ensures result === event.ctrlKey;
    { const before = event.ctrlKey; event.preventDefault(); return before && event.ctrlKey; }
    function enabled(input: HTMLInputElement): boolean ensures result; { return !input.disabled; }
    function same(a: HTMLInputElement, b: HTMLInputElement): boolean ensures result; { return a.checked === b.checked; }
    function distinct(a: HTMLInputElement, b: HTMLInputElement): boolean ensures result; { return a.checked !== b.checked; }
    function stale(event: Event): boolean ensures result;
    { const before = event.defaultPrevented; event.preventDefault(); return before === event.defaultPrevented; }
    function smooth(ctx: CanvasRenderingContext2D): boolean ensures result;
    { const before = ctx.imageSmoothingEnabled; ctx.restore(); return before === ctx.imageSmoothingEnabled; }
  `);
  expect(report.verified).toEqual(['counts', 'kept']);
  expect(report.diagnostics.map((d) => d.message).toSorted()).toEqual([
    ...Array(2).fill('Expected a declared library field'),
    ...Array(3).fill('Postcondition failed'),
  ]);
  // Neither the Web IDL type nor the specification makes these stable booleans.
  const omitted = [
    ['HTMLElement', 'hidden'],
    ['HTMLImageElement', 'complete'],
    ['Event', 'cancelBubble'],
    ['Event', 'returnValue'],
    ['Navigator', 'onLine'],
    ['Window', 'closed'],
  ];
  for (const [type, field] of omitted) expect(libraries.get(type!)!.fields.has(field!), field).toBe(false);
});

test('the textarea example runs on structural inputs', async () => {
  const report = await compile(['examples/platform/textarea.rts'], { compilerOptions: dom });
  expect(report.diagnostics).toEqual([]);
  const { charactersLeft } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0]!.javascript)
  );
  const cases = [
    [-1, 5, -1],
    [10, 4, 6],
    [10, 10, 0],
    [10, 12, 0],
  ];
  for (const [maxLength, textLength, left] of cases) expect(charactersLeft({ maxLength, textLength })).toBe(left);
});
