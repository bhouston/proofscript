---
title: 'Three.js: when the output is also an input'
---

# Three.js: when the output is also an input

Three.js methods usually write their result into a vector you pass in, which avoids allocating a new object on every call. We wrote contracts for part of the library and asked RattleScript what happens when that vector is one the method is still reading.

The contracts and fixes live on [our fork](https://github.com/bhouston/three.js/tree/bf289493465eea25af1ca42b78dc121c314b41d7). No fix has been accepted upstream, and we do not speak for the Three.js maintainers, who may not consider these cases bugs. A library can reasonably require a separate target.

## Two results you can reproduce

Run this in an unmodified Three.js checkout. We used [a691def](https://github.com/mrdoob/three.js/tree/a691def3a43c3a367765b47fba569a3f0a1097bb), from 21 December 2026, on Node 26.3. Save it as `replay.mjs` in the root of the checkout and run `node replay.mjs`.

```js
import { Line3, Ray, Vector3 } from './src/Three.Core.js';

const segment = () => new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
const ray = () => new Ray(new Vector3(2, 0, 0), new Vector3(1, 0, 0));

// The midpoint of 1 and 5.
const a = segment();
console.log(a.at(0.5, new Vector3()).x);
const b = segment();
console.log(b.at(0.5, b.start).x);

// Three units along +x from 2.
const c = ray();
console.log(c.at(3, new Vector3()).x);
const d = ray();
console.log(d.at(3, d.direction).x);
```

```text
3
4
5
8
```

The first and third calls use a new vector and are right. The second moves the start of a line to its midpoint and gets 4 instead of 3. The fourth reuses the ray's direction for the result and gets 8 instead of 5. Nothing throws and no value is unusual.

Moving an endpoint is a natural way to shorten a line. Reusing a ray's direction is less common.

## Why it happens

Here is the upstream `Line3.at`:

```js
at( t, target ) {

	return this.delta( target ).multiplyScalar( t ).add( this.start );

}
```

`delta( target )` writes `end - start` into `target`. When `target` is `this.start`, the start is gone before `add( this.start )` reads it. `Ray.at` has the same problem: it copies the origin into the target, then reads the direction.

## The contract

A contract can refer to a value before the call with `old(...)`. This is the `x` clause of `Line3.at` on the fork. The `y` and `z` clauses match it.

```js
/**
 * @ensures result === target
 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : t === 1 ? old( this.end.x ) : old( this.start.x ) + ( old( this.end.x ) - old( this.start.x ) ) * t )
 */
```

In words: the answer is computed from the line as it was when the method was called. The special cases at 0 and 1 ask for exact endpoints, which is a separate floating-point question. Nothing in the contract mentions sharing. RattleScript considers whether any of the objects might be the same one.

## What the solver reports

We put the upstream body of `at` back under the fork's contract and ran the checker. This is the `Line3.at` part of the output, with the long source line cut:

```console
$ pnpm rts check --isolated --float64 build/three/math/Line3.js
build/three/math/Line3.js:160:5  Postcondition failed
  160 | 	 * @ensures Object.is( target.x, t === 0 ? old( this.start.x ) : …
      | 	   ^
  Counterexample  t = 1, target.x = 1, target.y = 1, target.z = 1, this.end.x = 1, this.end.y = 1, this.end.z = 1, this.start.x = 1, this.start.y = 1, this.start.z = 1, alias.target.this.end = false, alias.target.this.start = true, alias.this.end.this.start = false
```

The useful part is `alias.target.this.start = true`: the target is the start. The line runs from (1, 1, 1) to (1, 1, 1), so every point on it is (1, 1, 1). On unmodified upstream, `line.at( 1, line.start )` returns (0, 0, 0).

With the coordinates fixed to the first example by extra `@requires` lines, the solver makes the same choice: `t = 0.5`, start 1, end 5, `alias.this.start.target = true`.

`Ray.at` was harder. With no restriction on the inputs, most of our runs ended as `Inconclusive solver result`, which is neither a proof nor a bug. A few found a counterexample, with extremely large or small numbers. With the origin, direction and distance fixed to the example above, the solver found the sharing: `alias.this.direction.target = true`.

## The fix

On the fork, `Line3.at` calls a method that reads each component before overwriting it:

```js
return target.lerpVectors(this.start, this.end, t);
```

`Ray.at` works out all three components before writing any:

```js
return target.set(
  this.origin.x + this.direction.x * t,
  this.origin.y + this.direction.y * t,
  this.origin.z + this.direction.z * t,
);
```

Neither allocates. Both verify, for separate and shared targets alike:

```console
$ pnpm rts check --isolated --float64 submodules/three.js/src/math/Line3.js
✓ Line3.at
  0 preconditions, 4 postconditions, 0 return refinements, built-in checks passed, number defaults to float64
```

That output is trimmed to one of the eleven methods the command verifies.

## Who found what

A checker that confirms a known problem is less impressive than one that finds it, so here is the split.

- **Seen at runtime or in review first.** Both `at` methods above. The solver confirmed them later. The same goes for an [animation error on Bézier tracks with flat time handles](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) and for `Object3D.add` accepting an ancestor as a child, which can disconnect a subtree.
- **Found by the solver first.** The setters and copies on lines, rays, triangles and boxes, and several box operations.
- **Not recorded.** For some findings, such as `Ray.closestPointToPoint`, our notes do not establish which came first.

Here is one the solver found first. Reversing a segment looks harmless:

```js
const line = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
line.set(line.end, line.start);
console.log(line.start.x, line.end.x); // 5 5
```

The expected result is `5 1`. Upstream copies the new start first, which overwrites the vector it is about to read as the new end. With the upstream body under the fork's contract, the solver reports `alias.this.start.end = true`: the incoming end is the current start. The fork saves the incoming end before writing, and that version verifies.

## How much of Three.js was checked

RattleScript verifies **515 of 3,909 eligible declarations (13.2%)** on the fork. Of these, 369 are among the 556 functions and methods in `src/math` (66.4%). Outside math, it verifies 113 of 3,241 functions and methods. It also verifies 33 of 383 accessors. Constructors and static members are not counted.

An earlier count of 635 included 120 declarations that verified only because the checker assumed too much about classes: that getters were stored fields, and that no code replaced a method. It now rejects classes where it cannot confirm that. All 120 are outside the math functions.

Read those figures with these limits in mind:

- **The contracts were written for this project on a fork, not inferred by RattleScript.** Upstream Three.js has none of them.
- **Many contracts restate the formula.** The contract for `addVectors` says that `x` is the sum of the two `x` values. Such a proof shows that the original inputs are used, even when objects are shared. It does not show that the formula is the right one.
- **Some proofs need extra conditions.** Several require distinct objects. `Line3.set`, for example, requires its own start and end to be different vectors.
- **The arithmetic is modeled.** Rounding, NaN and infinities follow 64-bit floating point. Square root is assumed to be correctly rounded, and sine and cosine are abstract functions with no accuracy claim.
- **The object model is simplified.** Getters that only return an expression over fields are expanded, and other getters are rejected. The model assumes that there are no proxies, that code in other modules does not replace methods or redefine fields, and that callbacks behave as declared.

## What was not proved

- The other 3,394 eligible declarations, which include most of the code outside math.
- That anything renders correctly.
- That these failures happen in real applications. We have no usage data, and many of the findings need an unusual shared object or extreme numbers.
- That the fork is free of the remaining problems. The Bézier error and the scene graph cycle are still open there.

## Run it yourself

From a [RattleScript checkout](https://github.com/bhouston/rattlescript):

```sh
git submodule update --init --depth 1 submodules/three.js
pnpm install --frozen-lockfile
pnpm build
pnpm rts check --isolated --float64 submodules/three.js/src/math/Line3.js
```

To see the failure, copy `submodules/three.js/src` to `build/three`, replace the body of `at` in `build/three/math/Line3.js` with the upstream body above, and check that file with the same flags.

`pnpm check:three` checks the whole fork and takes much longer. The [full report](https://github.com/bhouston/rattlescript/blob/main/packages/three/threejs-formal-verification.md) lists every finding, including the ones that need extreme inputs.
