import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deepStrictEqual } from 'node:assert';
import { pathToFileURL } from 'node:url';
import { assertDataFields } from '../src/index.js';
import { verify, verifyWithAssumptions } from '../src/verify.js';

// Replace the formula contract with independent expected values. Separate
// queries let the solver propagate the exact inputs before bit-blasting.
const path = 'submodules/three.js/src/math/interpolants/LinearInterpolant.js';
const source = readFileSync(path, 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-three-'));
try {
  // Exercise the fork's actual implementation with conditional guarantees.
  const math = readFileSync('submodules/three.js/src/math/MathUtils.js', 'utf8');
  const clamp = math.indexOf('function clamp(');
  const fragment = math.slice(math.lastIndexOf('/**', clamp), math.indexOf('\n}', clamp) + 2);
  const named = fragment.replace('value >= min || result === min', 'lower: implies(value < min, result === min)');
  if (named === fragment) throw new Error('Missing MathUtils.clamp endpoint contract');
  const clampFile = join(dir, 'clamp.js');
  for (const broken of [false, true]) {
    const code = broken ? named.replace('result === min', 'result === max') : named;
    writeFileSync(clampFile, code);
    const check = await verify([clampFile], { isolated: true, numericMode: 'float64' });
    if (
      broken
        ? check.diagnostics[0]?.clause !== 'lower' || !check.diagnostics[0].counterexample
        : check.diagnostics.length || !check.verified.includes('clamp')
    )
      throw new Error(`Conditional clamp check failed: ${JSON.stringify(check)}`);
  }
  console.log('✓ MathUtils.clamp verifies and identifies a deliberately wrong endpoint by name');

  for (const [time, expected] of [
    [-5e307, 0.25],
    [0, 0.5],
    [5e307, 0.75],
  ] as const) {
    const file = join(dir, 'LinearInterpolant.js');
    const contract = `* @requires disjointFloat64( this.sampleValues, this.resultBuffer )
     * @requires this.sampleValues.length === 6
     * @requires this.resultBuffer.length === 3
     * @requires this.valueSize === 3
     * @requires i1 === 1
     * @requires Object.is( t0, -1e308 )
     * @requires Object.is( t1, 1e308 )
     * @requires Object.is( t, ${time} )
     * @requires Object.is( this.sampleValues[ 0 ], 0 )
     * @requires Object.is( this.sampleValues[ 3 ], 1 )
     * @ensures result[ 0 ] === ${expected}
     `;
    const annotated = source.replace(
      /\* @requires disjointFloat64(?:(?!\*\/)[^])*(?=\*\/\s*interpolate_\s*\()/,
      contract,
    );
    if (annotated === source) throw new Error('Missing LinearInterpolant contract');
    writeFileSync(file, annotated);
    const report = await verify([file], { isolated: true, numericMode: 'float64' });
    if (report.diagnostics.length || !report.verified.includes('LinearInterpolant.interpolate_'))
      throw new Error(`Interpolation at ${time} failed: ${JSON.stringify(report)}`);
    console.log(`✓ LinearInterpolant.interpolate_ at ${time} yields ${expected} in component zero`);
  }

  const light = readFileSync('submodules/three.js/src/lights/RectAreaLight.js', 'utf8');
  const getter = light.replace(
    /\* @snapshot\b(?:(?!\*\/)[^])*(?=\*\/\s*get power\s*\()/,
    `* @requires Object.is( this.intensity, 1e308 )
     * @requires Object.is( this.width, 2 )
     * @requires Object.is( this.height, 0.25 )
     * @ensures Object.is( result, 5e307 * Math.PI )
     `,
  );
  const both = getter.replace(
    /\* @snapshot\b(?:(?!\*\/)[^])*(?=\*\/\s*set power\s*\()/,
    `* @requires Object.is( power, 1e308 )
     * @requires Object.is( this.width, 1e308 )
     * @requires Object.is( this.height, 2 )
     * @ensures Object.is( this.intensity, 0.5 / Math.PI )
     `,
  );
  if (getter === light || both === getter) throw new Error('Missing RectAreaLight power contract');
  const file = join(dir, 'RectAreaLight.js');
  writeFileSync(file, both);
  const report = await verify([file], { isolated: true, numericMode: 'float64' });
  if (
    report.diagnostics.length ||
    !['RectAreaLight.get.power', 'RectAreaLight.set.power'].every((name) => report.verified.includes(name))
  )
    throw new Error(`RectAreaLight power checks failed: ${JSON.stringify(report)}`);
  console.log('✓ RectAreaLight power getter and setter preserve the two finite overflow cases');
  const vectorFile = 'submodules/three.js/src/math/Vector2.js';
  const vectors = await verifyWithAssumptions([vectorFile], { isolated: true, numericMode: 'float64' });
  deepStrictEqual(vectors.diagnostics, []);
  const fields = vectors.assumptions.find((item) => item.name === 'Vector2.copy')?.fields;
  deepStrictEqual(fields, [
    { root: 'this', read: [], write: ['x', 'y'] },
    { root: 'v', read: ['x', 'y'], write: [] },
  ]);
  const { Vector2 } = await import(pathToFileURL(vectorFile).href);
  const target = new Vector2();
  for (const v of [Object.freeze(new Vector2(1, 2)), target]) {
    for (const requirement of fields) assertDataFields(requirement.root === 'this' ? target : v, requirement);
    target.copy(v);
  }
  console.log('✓ Vector2.copy field requirements accept a frozen source and an in-place copy');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
