# Three.js verification with RattleScript

## Summary

**Start with in-place line and ray calculations.** Shortening a line by moving its start to its midpoint can move it to the wrong position. A ray can return the wrong hit point even when the distance is correct. Both failures take small numbers and one reused vector. The other priorities are a Bézier animation error on valid tracks and a scene graph operation that can disconnect a whole subtree.

| Suggested order | User action                                                                   | Consequence                                            | Recommendation                                                                    |
| --------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| 1               | [Reuse a line endpoint or ray direction](#in-place-line-and-ray-calculations) | Silent position error, even at a line endpoint         | Submit separate Line3 and Ray patches with regression tests.                      |
| 2               | [Play a track with flat time handles](#animation-sampling)                    | A position error near a key without any object sharing | Submit a solver fix with a public playback test.                                  |
| 3               | [Move a parent under its descendant](#scene-graph-cycles)                     | Lost subtree and unbounded traversal                   | Discuss the cost of an ancestor check before changing every add.                  |
| 4               | [Reverse a segment or change triangle winding](#shared-inputs-and-outputs)    | Vertices collapse onto each other                      | Start with Line3.set. Use the response to decide whether to extend this behavior. |

The [inventory](#shared-inputs-and-outputs) also covers [precision and input assumptions](#precision-and-input-assumptions) and [extreme scales](#extreme-scales). The [proof coverage](#verification-scope), [model limits](#verification-model-and-remaining-gaps) and [reproduction commands](#reproduce-the-checks) follow the triage.

### How to read the ratings

Severity combines impact with the likelihood of a typical caller triggering the problem. These are qualitative judgments based on the required inputs and API use. We have no usage telemetry.

- **High** means a plausible workflow can silently give a materially wrong result or break traversal. None appears widespread across ordinary scenes.
- **Medium** means a natural but less frequent in-place edit or a specialized workflow gives a wrong answer. Consider a focused fix.
- **Low** means an unusual storage choice, malformed input or negligible numerical difference. Wait for a concrete application failure.
- **Defer** means the significant failure needs exceptional magnitudes or precision. Keep the counterexample here and skip an upstream PR.

An **alias** means two names refer to the same mutable object. Reusing a target is common. Reusing an input that the method still needs is a narrower case. Writing the result into that input intentionally changes it. The question is whether the returned value agrees with a calculation made from the original inputs. No method can store two different results in one vector.

**Evidence and status.** Cases marked **replayed** were run with Node 26.3 against [upstream dev at a691def](https://github.com/mrdoob/three.js/tree/a691def3a43c3a367765b47fba569a3f0a1097bb) on 2026-12-21. Other entries summarize the linked investigations. **Fork** means the annotated fork contains a repair. **Branch** means a separate patch is recorded. **Open** refers to the report's baseline. None of these labels implies upstream acceptance. The same failure reported on two branches appears once below.

Run the examples from an upstream Three.js checkout with `node --input-type=module` and the snippet on standard input. The annotated fork already fixes several of these cases.

### In-place line and ray calculations

These cases were replayed with fresh objects per call. All coordinates below are on the x axis. The control is the same call with a fresh target.

| Method                    | Trigger and likelihood                                                                                               | Expected → observed x                    | Severity | Repair |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | -------- | ------ |
| Line3.at                  | Move the start of [1, 5] halfway along the segment. Natural clipping operation.                                      | 3 → 4                                    | High     | Fork   |
| Line3.closestPointToPoint | Snap that start to the projection of 3. Same clipping pattern.                                                       | 3 → 4                                    | High     | Fork   |
| Ray.at                    | Origin 2, unit direction +x, distance 3. Recycle direction after the last query. Less common than moving the origin. | 5 → 8                                    | Medium   | Fork   |
| Ray.closestPointToPoint   | Project 5 using that ray. Advancing the origin is plausible. Reusing direction is rarer.                             | 5 → 6 into origin, 5 → 20 into direction | High     | Fork   |
| Ray.distanceSqToSegment   | Segment from (5, −1, 0) to (5, 1, 0). Reuse direction for the optional ray point. Rare.                              | 5 → 8 even though squared distance is 0  | Low      | Branch |

```js
import { Line3, Ray, Vector3 } from './src/Three.Core.js';

const line = new Line3(new Vector3(1, 0, 0), new Vector3(5, 0, 0));
console.log(line.at(0.5, line.start).x); // 4 instead of 3

const ray = new Ray(new Vector3(2, 0, 0), new Vector3(1, 0, 0));
console.log(ray.at(3, ray.direction).x); // 8 instead of 5
```

The line stores a scaled difference in the start before adding the start. At parameters 0, 0.5 and 1 this gives 0, 4 and 8. Writing into the end or a fresh target gives 1, 3 and 5. The ray copies the origin over the direction before applying the distance. Writing into the origin works for Ray.at. Ray.closestPointToPoint also stores an intermediate displacement in the output, so even the origin fails there.

**Line3 PR.** Use the existing component-wise `lerpVectors` in `at` and route `closestPointToPoint` through `at` after computing the parameter. Test both endpoints as targets, a fresh vector, clamping and the returned target identity. Keep endpoint reversal in its own setter patch.

**Ray PR.** Evaluate the three result components before setting the target. Compute the projection independently of the target and reuse `at` for the forward branch and optional ray point. Cover points behind the origin, both shared targets and a fresh target. Preserve the distance return value. Neither patch needs per-call allocations. See the [original cases](#a-destination-overwrote-a-live-input) and [separate patch](#related-fixes-on-separate-threejs-branches).

### Animation sampling

**High · Open · replayed.** BezierInterpolant.evaluate can give a large value error on a monotone time curve. This requires explicit Bézier time handles and a sample near a flat tangent. It affects a subset of animation users, including tracks of the type produced by [ColladaComposer](https://github.com/mrdoob/three.js/blob/a691def3a43c3a367765b47fba569a3f0a1097bb/examples/jsm/loaders/collada/ColladaComposer.js#L721). The following synthetic playback case uses a normal frame cadence. No imported asset was tested.

```js
import { AnimationClip, AnimationMixer, InterpolateBezier, NumberKeyframeTrack, Object3D } from './src/Three.Core.js';

const key = 0.9999;
const track = new NumberKeyframeTrack('.position[x]', [key, key + 1], [0, 100], InterpolateBezier);
track.settings = {
  outTangents: new Float32Array([key, 100 / 3, 0, 0]),
  inTangents: new Float32Array([0, 0, key, 200 / 3]),
};
const object = new Object3D();
const mixer = new AnimationMixer(object);
mixer.clipAction(new AnimationClip('move', 2, [track])).play();
for (let i = 0; i < 60; i++) mixer.update(1 / 60);
const fraction = (mixer.time - track.times[0]) / (track.times[1] - track.times[0]);
console.log(object.position.x, 100 * Math.cbrt(fraction)); // about 6.4394 vs 4.6418
```

Both time handles sit at the first key, so normalized time is the cube of the curve parameter. Value is linear in that parameter up to Float32 rounding. The [direct interpolant cases](#flat-time-tangents-in-bézier-interpolation) reproduced with Float32 and Float64, including the correct control at 0.125. Newton iteration can stop on a small slope or exhaust its iteration budget.

**PR.** Keep the fast path for converged samples. Try a bounded bracketed fallback for monotone time when Newton stalls. Check the value against the cube root near both ends, using a mirrored curve for the other end. Include exact keys, ordinary handles and missing tangents. A small time residual alone can hide a large value error near a flat tangent. Preserve existing behavior for ambiguous nonmonotone curves unless maintainers choose a root selection rule.

### Scene graph cycles

**High · Open · replayed.** After `root.add(a)` and `a.add(b)`, calling `b.add(a)` removes a from root and makes a and b each other's parent. The root now has no children. Traversing from a revisits it indefinitely. This requires an invalid move, plausible in a hierarchy editor or a reparenting script. Normal tree construction is unaffected. See the [bounded traversal reproduction](#an-ancestor-can-become-its-own-descendant-121).

**Discuss first.** Reject an ancestor before removing it from its current parent or firing events. Walking the proposed parent's ancestors costs time proportional to depth. Consider skipping the walk for a leaf child. Test direct self-add, two-node and deeper cycles, unchanged parents and events on rejection, and valid reparenting. Stop the test after a repeated visit to avoid relying on stack exhaustion.

### Shared inputs and outputs

The following failures all occur with small numbers. The ratings distinguish operations a user might naturally perform in place from cases that require deliberately sharing internal storage. The [setter evidence](#additional-counterexamples-at-0152311), [fork repairs](#repairs-after-the-counterexamples), [box construction](#box-construction-and-bézier-slopes), [separate patches](#related-fixes-on-separate-threejs-branches) and [bounding sphere reproduction](#a-shared-center-halves-the-bounding-sphere-radius) give details.

| Construction or mutation            | Trigger and effect                                                                                              | Severity | Status                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------ |
| Line3.set                           | Reversing with `line.set(line.end, line.start)` turns [1, 5] into [5, 5]. Replayed.                             | Medium   | Fork                           |
| Line3.copy                          | Two segments share the destination start as the source end. Copy destroys that end.                             | Low      | Fork                           |
| Ray.set, Ray.copy                   | The old origin is also the incoming direction. Updating the origin changes the direction.                       | Low      | Fork                           |
| Triangle.set                        | Swap vertices to reverse winding. An earlier write can erase a later vertex and collapse the triangle.          | Medium   | Fork                           |
| Triangle.copy                       | Triangles sharing vertices in different positions can lose a vertex on copy.                                    | Medium   | Fork                           |
| Line3.applyMatrix4                  | Construct a zero-length segment with the same vector twice. Translation by 1 moves it twice. Replayed.          | Medium   | Fork                           |
| Box2, Box3 set and copy             | New maximum shares the old minimum. The new minimum overwrites it.                                              | Low      | Fork                           |
| Box2, Box3 setFromCenterAndSize     | Center is the lower bound. With center and size 1, maximum becomes 1 instead of 1.5. Replayed.                  | Medium   | Fork                           |
| Box2, Box3 translate                | Offset is the minimum. Translating [1, 3] by 1 gives [2, 5] instead of [2, 4]. Replayed.                        | Low      | Fork                           |
| Box2, Box3 expandByVector           | Expansion is the minimum. Expanding [1, 3] leaves the upper bound at 3 instead of 4. Replayed.                  | Low      | Fork                           |
| Box2, Box3 union                    | Empty inverted receiver shares its minimum with the other maximum. Union loses the maximum. Replayed.           | Low      | Fork                           |
| Plane.setFromNormalAndCoplanarPoint | Use the old normal as the point. Copying the new normal first shifts the plane.                                 | Low      | Fork                           |
| SphericalHarmonics3.scale           | Manually repeat a coefficient reference. Scaling by 2 multiplies it by 4. Constructors create distinct vectors. | Low      | Distinct coefficients required |

| Result written over an input                  | Trigger and effect                                                                                                          | Severity | Status |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------- | ------ |
| LineCurve, LineCurve3 getPoint and getPointAt | Truncate a curve into its first endpoint. Midpoint of [1, 5] becomes 0 instead of 3. Replayed via getPointAt.               | Medium   | Branch |
| Triangle.getMidpoint                          | Store the centroid in vertex c. Coordinates 1, 2, 0 give 2 instead of 1.                                                    | Medium   | Fork   |
| Triangle.getNormal                            | Store into a or b before computing the second edge. A valid face can give a zero normal. Replayed with a.                   | Low      | Branch |
| Triangle.getInterpolation                     | Recycle a vertex value as output. Clearing it loses its weighted contribution.                                              | Medium   | Branch |
| Triangle.getInterpolatedAttribute             | Recycle barycentric weights as the result. Clearing them gives zero even at a vertex. Replayed.                             | Medium   | Branch |
| Box3.getBoundingSphere                        | Construct a sphere with either box corner as its center. Radius 1 instead of 2 excludes both original endpoints. Replayed.  | Medium   | Open   |
| Box2, Box3 clampPoint                         | Write into a bound. A point outside can remain outside the original box. Replayed.                                          | Low      | Fork   |
| Sphere.clampPoint                             | Write into the center. Clamping x = 2 to a unit sphere returns 0 instead of 1. Replayed.                                    | Low      | Fork   |
| Plane.projectPoint                            | Write into the normal. For the plane x = 0, projecting x = 2 gives −6. Replayed.                                            | Low      | Fork   |
| Matrix3.transposeIntoArray                    | Use the matrix's own elements. Earlier stores overwrite later reads. The dedicated transpose method already works in place. | Low      | Fork   |
| SphericalHarmonics3.getAt, getIrradianceAt    | Recycle coefficient 1–8. A term disappears or changes before accumulation. Replayed with coefficient 1.                     | Low      | Fork   |
| Capsule.getCenter                             | Recycle the start. The end overwrites it before averaging.                                                                  | Low      | Branch |
| OBB.clampPoint                                | Recycle halfSize. Copying the center destroys the clamping limits.                                                          | Low      | Branch |

For the next round, prioritize the smallest natural edits. Save the incoming end before copying the start in Line3.set. Check reversal, unchanged destination identities and a distinct source. For Box3.getBoundingSphere, measure the diagonal before writing the center. Compare both shared corners to a fresh sphere using **saved** endpoints. The center write still changes the shared box corner. No failure with an independent sphere was observed.

### Precision and input assumptions

| Method                       | Ordinary trigger and effect                                                                      | Severity | Status                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | -------- | ----------------------- |
| MathUtils.smootherstep       | At 0.999999 on [0, 1] the result is 1.0000000000000018. A strict range check can fail. Replayed. | Low      | Fork                    |
| CatmullRom                   | At t = 1 the selected 0.1 becomes 0.09999999999999987. Only exact comparison usually notices.    | Low      | Fork                    |
| QuadraticBezier, CubicBezier | First control point −0 becomes +0 at t = 0. Same geometric position.                             | Low      | Fork                    |
| Box2, Box3 intersect         | Overlapping bounds lose the sign of zero. Same extent.                                           | Low      | Fork                    |
| Box3.setFromArray            | Incomplete xyz triples. Replayed with [1, 2, 3, 4], yielding maximum (4, NaN, NaN).              | Low      | Input policy unresolved |

The [strided scan](#inference-on-a-strided-box-scan) used an adapted model. The runtime result above confirms the effect on malformed data. Decide whether to reject or ignore trailing coordinates before proposing a change. Complete triples avoid it. See also [spline endpoints](#spline-cancellation-and-signed-zero) and [signed zero in box intersection](#branches-early-returns-and-fixed-loops).

### Extreme scales

**Defer every row.** The examples establish arithmetic limits. No material failure at typical scene scales was demonstrated for these cases. The endpoint and midpoint rows are separate because repairing an endpoint does not repair the interior.

| Methods                                                     | Required input and failure                                                                          | Status |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------ |
| Line3.closestPointToPointParameter, closestPointToPoint     | Project the end of a segment of length 1e200 or 1e−200. Parameter becomes NaN or 0 instead of 1.    | Open   |
| Vector2/3/4 lerp and lerpVectors, Color.lerp and lerpColors | 1e16 → 1 ends at 0. Opposite extremes can give NaN at weight 0.                                     | Fork   |
| MathUtils.mapLinear, inverseLerp endpoints                  | Output cancellation at 1e16 or overflow of opposite finite differences near 1e308.                  | Fork   |
| MathUtils.mapLinear interior                                | Identity map over [0, 1e200] gives infinity at midpoint. A subnormal identity example returns zero. | Open   |
| MathUtils.inverseLerp, smoothstep, smootherstep             | Midpoint of [−1e308, 1e308] gives 0 instead of 0.5.                                                 | Open   |
| LinearInterpolant.interpolate_                              | Same extreme key times give first component 0 instead of 0.5.                                       | Fork   |
| cubicBezierSlope                                            | Opposite controls near 1e308 give NaN at an endpoint. Public reachability unclear.                  | Fork   |
| CatmullRom                                                  | At 1e16 the endpoint can be 4 instead of 1. At 1e308 it can be NaN.                                 | Fork   |
| RectAreaLight.power                                         | Intensity 1e308 can make the getter infinite. Width 1e308 can make the setter store zero.           | Fork   |
| Sphere.containsPoint                                        | Squaring a radius of 1e200 and a larger distance yields two infinities. A distant point passes.     | Open   |
| Vector2.angleTo, Vector3.angleTo                            | At lengths 2^300 or 2^−300 a vector makes a right angle with itself.                                | Open   |
| MathUtils.floorPowerOfTwo, ceilPowerOfTwo                   | Integers just below or above 2^49 cross the rounding bound. Far beyond practical texture sizes.     | Open   |
| Ray.intersectsPlane                                         | Slope and distance near 1e−300 multiply to signed zero. A forward hit is missed.                    | Open   |
| Box2.getCenter, Box3.getCenter                              | A point box near ±1e308 has an infinite center.                                                     | Open   |

### Observations outside the bug queue

[Layer 31](#layer-31-has-two-numeric-representations) has signed and unsigned representations with identical membership. [ImageBitmapLoader.abort](#cancellation-during-image-decoding-118) cancels fetch and can leave decoding in progress. [getVectorLength](#gpu-buffer-layout-interleaving-and-update-ranges) needed clearer units. None demonstrated a runtime contract violation. Deliberately failing verifier fixtures, missing proofs and inconclusive queries do not count as application defects.

### Upstream submission checklist

1. Reproduce on current Three.js dev and search existing issues and PRs. Record the revision, a minimal public call, expected result, observed result and a passing control. For shared inputs use a fresh fixture for every call.
2. Add a failing QUnit regression importing src. Patch one behavior per branch, without contract annotations or generated files. Check return identity, unaffected inputs and ordinary paths. Run targeted ESLint and the relevant unit suite, plus build and tree-shaking checks for core changes.
3. Have the contributor review and explain the patch under the [Three.js AI policy](https://github.com/mrdoob/three.js/blob/dev/.github/CONTRIBUTING.md#ai-policy). Open one focused PR at a time against dev. Link the issue, test and upstream disposition here. Pause broader alias changes if maintainers prefer a distinct-target requirement.

## Verification scope

### How the findings were discovered

The ratings above describe user impact. The following groups preserve the distinction between discovery and later confirmation.

- **Runtime or review first.** Both at methods, Line3 projection and closest point, triangle centroid, sphere clamp, harmonic sampling and the additional branch fixes, flat time tangents, vector angles, power-of-two rounding, subnormal identity mapping, box centers and bounding spheres, and the scene cycle. The solver later confirmed several, including both at methods.
- **Solver first.** Line, ray, triangle and box setters and copies, box translation, expansion, union and center construction, plane construction, shared line transforms, smootherstep overshoot, matrix transpose, the internal Bézier slope, linear interpolation, spline endpoints, sphere containment and the four MathUtils midpoint cases. The incomplete vertex finding came from an adapted model.
- **Discovery order unclear.** Ray.closestPointToPoint, vector, color and MathUtils endpoints, box intersection, repeated harmonic scaling, rectangular light power and ray–plane intersection. Solver confirmation alone does not establish which investigation found them first.

### Coverage and assumptions

We started with [Three.js 3927a1f](https://github.com/mrdoob/three.js/tree/3927a1ffcee160651548290b611850d55962bc1b). The changes below live on [the annotated fork](https://github.com/bhouston/three.js/tree/bf289493465eea25af1ca42b78dc121c314b41d7). Separate patches are identified explicitly. This report makes no claim about acceptance upstream.

RattleScript verifies **635 of 3,909 eligible declarations (16.2%)**. This includes 369 of 556 math functions and methods (66.4%), 232 of 3,241 functions and methods outside math (7.2%) and 34 of 383 accessors. Constructors and static members are excluded from the 3,909. These numbers depend on the following:

- **Hand-written contracts in a fork.** The fork's `src` carries 3,236 contract tag lines (2,543 `@ensures`, 536 `@requires`, 128 `@snapshot`, 29 `@writes`). A declaration counts only against its own contract. Many contracts restate the implemented formula, for example `addVectors` ensures `Object.is(this.x, old(a.x) + old(b.x))`. Such a proof mainly establishes evaluation order and safety under aliasing, not that the formula is the right one. Independent properties, where stated below, are called out separately.
- **Isolated, float64 checking.** Checks run in isolated mode under binary64 arithmetic. The model assumes stable object references and data fields, static dispatch, and no proxies, getters with side effects or arbitrary callbacks. Sine, cosine, tangent, acos and atan2 are abstract functions; square root is assumed correctly rounded. Constructors are excluded and not checked. Matrix proofs assume ordinary dense numeric arrays, and buffer proofs assume stable Float64Array storage. Many proofs also require distinct destination objects or a state-preserving change callback. See [Verification model and remaining gaps](#verification-model-and-remaining-gaps).

## Declaration coverage and blocker tracking

Run `pnpm check:three` with the pinned submodule. Open `coverage/three/index.html` to search for a declaration, filter by status or kind, expand directories and files, and follow links to exact source lines. CI publishes it in the `three-coverage` artifact alongside `results.json` (IDs, diagnostics and counts) and `changes.md` (gains and regressions).

### Coverage by pull request

Eight comment-only changes add 98 declarations to the previous 537. The inventory still has 3,274 eligible declarations without a substantive contract. Coverage counts each method once regardless of complexity. In particular, 47 of the new proofs pin a cache policy to a Boolean value. A policy proof does not establish the correctness of the generated shader.

| Three.js change                                                                | New declarations | What the checks cover                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------ | ---------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Math #387](https://github.com/bhouston/three.js/pull/387)                     |                4 | Four branches of quaternion extraction, triangle plane construction and two vector angle formulas. The contracts assume valid square-root arguments and exclude NaN angle quotients for nonzero denominators. The extreme-scale angle failure remains reproducible. |
| [Nodes #388](https://github.com/bhouston/three.js/pull/388)                    |               65 | Cache policies, parameter and node identifiers, shader names, access modes, atomic state and related settings.                                                                                                                                                      |
| [State changes #389](https://github.com/bhouston/three.js/pull/389)            |               12 | Loader configuration and preservation of unrelated paths, uniform naming, playback completion, inspector state, scissor state and two descriptor resets.                                                                                                            |
| [Shader lines and buffers #390](https://github.com/bhouston/three.js/pull/390) |                2 | Empty lines are filtered while whitespace-only lines are retained. The default buffer update requests an upload.                                                                                                                                                    |
| [Earcut #391](https://github.com/bhouston/three.js/pull/391)                   |                3 | Binary64 triangle predicates, first-vertex exclusion and the sign helper in the vendored source. Triangulation as a whole remains unchecked.                                                                                                                        |
| [Canvas and renderer #392](https://github.com/bhouston/three.js/pull/392)      |                7 | Viewport and scissor copies, target identity, pixel ratio and logical and physical sizes.                                                                                                                                                                           |
| [Buffer node #393](https://github.com/bhouston/three.js/pull/393)              |                1 | Clearing a writable array leaves zero update ranges.                                                                                                                                                                                                                |
| [Base policies #394](https://github.com/bhouston/three.js/pull/394)            |                4 | Three NodeBuilder fallback methods and Backend.hasCompatibility return false. These checks apply only to the base implementations.                                                                                                                                  |

**Documentation correction.** The base `Node.getHash()` documentation previously named `uuid`, but the implementation returns the numeric `id`. Calling the method on a new node confirmed the mismatch. #388 corrects the description and checks the result. Derived nodes can override the method.

### Verifier support needed

The following issues record counts from the annotated fork. Counts include overlapping candidates, so they cannot be added to estimate a coverage gain. Large groups are based on syntax in the missing-contract inventory at c414b7c. The individual issues identify reproduced examples and additional dependencies. Smaller groups give lower bounds. The isolation scan for #231 and #250 recorded the first diagnostic per declaration for 3,286 missing contracts after #387 through #391. It used a temporary postcondition in memory. Passing that step still leaves type checking and proof obligations. Six of the eight examples in #235 and all six in #236 already have proofs that could be strengthened or simplified.

| RattleScript issue                                                                                     | Declarations affected |
| ------------------------------------------------------------------------------------------------------ | --------------------: |
| [#243 Superclass calls](https://github.com/bhouston/rattlescript/issues/243)                           |                   304 |
| [#250 Resolution of JSDoc receiver types](https://github.com/bhouston/rattlescript/issues/250)         |                   125 |
| [#231 Unrelated numeric type shadowing](https://github.com/bhouston/rattlescript/issues/231)           |                   113 |
| [#245 Null and undefined writes](https://github.com/bhouston/rattlescript/issues/245)                  |                    73 |
| [#244 Delegated calls from void methods](https://github.com/bhouston/rattlescript/issues/244)          |                    69 |
| [#228 Boolean fields and accessors](https://github.com/bhouston/rattlescript/issues/228)               |                    31 |
| [#240 Reference assignment and identity](https://github.com/bhouston/rattlescript/issues/240)          |                    27 |
| [#246 String returns, literals and unions](https://github.com/bhouston/rattlescript/issues/246)        |                    27 |
| [#241 Default vector targets](https://github.com/bhouston/rattlescript/issues/241)                     |                    11 |
| [#227 Conditional version increments](https://github.com/bhouston/rattlescript/issues/227)             |                     9 |
| [#235 Binary64 solver timeouts](https://github.com/bhouston/rattlescript/issues/235)                   |                     8 |
| [#236 Pre-state expressions in preconditions](https://github.com/bhouston/rattlescript/issues/236)     |                     6 |
| [#242 Imported numeric constants](https://github.com/bhouston/rattlescript/issues/242)                 |                     4 |
| [#251 Numeric annotations on range arrays](https://github.com/bhouston/rattlescript/issues/251)        |                     4 |
| [#229 Nested getter reads](https://github.com/bhouston/rattlescript/issues/229)                        |                     3 |
| [#233 Fixed matrix column offsets](https://github.com/bhouston/rattlescript/issues/233)                |                     3 |
| [#249 Template substitutions in diagnostic paths](https://github.com/bhouston/rattlescript/issues/249) |                     3 |
| [#230 Loop clauses in JSDoc](https://github.com/bhouston/rattlescript/issues/230)                      |                     2 |
| [#232 Conditional scratch writes](https://github.com/bhouston/rattlescript/issues/232)                 |                     2 |
| [#234 Void buffer writes](https://github.com/bhouston/rattlescript/issues/234)                         |                     2 |
| [#239 Object array arguments](https://github.com/bhouston/rattlescript/issues/239)                     |                     2 |
| [#247 Matrix arguments to top-level functions](https://github.com/bhouston/rattlescript/issues/247)    |                     2 |
| [#177 Read-only record parameters](https://github.com/bhouston/rattlescript/issues/177)                |                     2 |
| [#248 Dependent scalar defaults](https://github.com/bhouston/rattlescript/issues/248)                  |                     1 |
| [#252 Upper bounds on Math.exp](https://github.com/bhouston/rattlescript/issues/252)                   |                     1 |

### Broader JSDoc coverage

[Three.js PR #386](https://github.com/bhouston/three.js/pull/386) adds 19 verified declarations across 27 comment-only file changes. All 518 previously verified declarations retain proofs. Ten scalar stores on `BufferAttribute` and `InterleavedBufferAttribute` now cover any complete row in stable, unnormalized Float64Array storage. The contracts cover the selected cell and preservation of every other cell. This replaces checks at fixed offsets. Switching the destination component in temporary copies failed verification.

| New declarations                                                                                         | Count | Scope                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Line3` closest point and parameter, `Plane.setFromCoplanarPoints`, `Matrix4.makeRotationFromQuaternion` |     4 | Binary64 formulas with private scratch vectors and trusted fixed zero and unit vectors. See the endpoint projection limits below.                       |
| `hue2rgb`                                                                                                |     1 | The two constant intervals within one hue turn. Wraparound and the sloped intervals remain unverified.                                                  |
| Node methods, backend policies and `Object3D.intersectsFrustum`                                          |    14 | Return values of individual implementations, including cache policy, parameter identity and vertical axis conventions. No claims about rendered output. |

Additional guarantees check original bounds and in-range values in vector and box clamps, the pole limits of `Spherical.makeSafe`, aligned buffer sizes, unit light intensity, film dimensions and timer conversions. Two independent clamp mutations failed even after the formula clauses were removed. The runtime regressions below cover [endpoint projection](#endpoint-projection-at-extreme-scales) and [flat time tangents](#flat-time-tangents-in-bézier-interpolation).

### Numeric types across the fork

[The wider migration](https://github.com/bhouston/three.js/pull/385) raised coverage from 488 to **518 of 3,909 eligible declarations (13.3%)**, with no lost proofs. The inventory includes 3,391 eligible declarations without a substantive contract and 811 exclusions. All changes in the 295 Three.js files were confined to comments.

| Newly verified declarations                                                     | Gain |
| ------------------------------------------------------------------------------- | ---: |
| Euler and Quaternion component getters, Vector2 and Vector4 dimension accessors |   15 |
| Material and MeshPhysicalMaterial getters                                       |    9 |
| BufferAttribute, InterleavedBuffer and UniformsGroup usage setters              |    3 |
| Renderer sample count, clear alpha and NumberNodeUniform value                  |    3 |

Across `src`, all 2,227 previous standalone `{number}` annotations on `@param`, `@return`, `@returns` and `@type` now use explicit numeric types. This count excludes compound types such as unions and arrays. A type alone does not verify a declaration. The isolated checks still need contracts and rely on the documented input and field assumptions. The checker rejected temporary mutations that swapped component reads, incremented usage values, returned the wrong material property or inverted clear alpha.

### Initial numeric JSDoc coverage

[The numeric annotations](https://github.com/bhouston/three.js/pull/384) bring the total to **488 of 3,909 eligible declarations (12.5%)**, up 12 with no lost proofs. Of 4,720 inventory entries, 3,421 lack a substantive contract and 811 are excluded. All 14 changed source files retain the same executable code.

The new proofs check the sign of the instance ID comparator for nonnegative safe integers, loop settings for the three supported animation modes, clear depth in [0, 1], byte-valued clear stencil inputs, five audio getters and three node getters. These are input assumptions. The proofs do not establish that callers always satisfy them. Reversing the ID comparison, storing repetitions as the loop mode or inverting clear depth each failed verification.

Six existing proofs now cover `setXY`, `setXYZ` and `setXYZW` on both `BufferAttribute` and `InterleavedBufferAttribute` for any valid complete row in stable, unnormalized Float64Array storage. The layout must fit the requested components within the stride. Each proof checks the returned object, the written components and preservation of every other cell. Writing y into z failed both `setXYZ` checks. Float32 storage and normalized conversions remain outside these proofs.

### Previous coverage

[Box contracts](https://github.com/bhouston/three.js/pull/382) and [the expanded annotation set](https://github.com/bhouston/three.js/pull/383) added **46 direct proofs across 28 files** with no lost proofs and no changes to executable Three.js code. At 2ee7771, 476 of 3,909 eligible declarations verify (12.2%). Of 4,720 inventory entries, 3,433 lack a substantive contract and 811 are excluded.

| Scope                       | a0914b2 | 2ee7771 |   Gain |
| --------------------------- | ------: | ------: | -----: |
| Math functions and methods  |     347 |     360 |     13 |
| Other functions and methods |      77 |     107 |     30 |
| Accessors                   |       6 |       9 |      3 |
| **Total**                   | **430** | **476** | **46** |

The four Box2 and Box3 center and size contracts check target identity and coordinate results against the original bounds, including shared destinations and empty boxes. They require non-NaN bounds and still admit the documented overflow. Reversing the size subtraction or changing the center multiplier to 1 failed each affected proof. The remaining math additions cover clones, reflection, ray queries and sphere bounds. The other files cover buffer and batch state, animation and audio updates, paths, light and scene metadata, nodes and renderer state. These checks do not establish rendering correctness. A proposed `PerspectiveCamera.getEffectiveFOV` contract remained inconclusive at the arctangent call and was left out.

This inventory includes top-level function declarations and top-level class members in src JavaScript files. Constructors, static and computed members are explicit exclusions. Nested functions, expressions and object literals are outside the inventory.

Only a successful isolated check with a nontrivial postcondition counts. Missing contracts do not imply frontend support. No speculative syntax classification is made for untested bodies. The first local diagnostic determines the primary blocker for a contracted declaration. Solver inconclusiveness is grouped with timeouts. Unmatched failures remain unclassified or unchecked. Counterexamples require replay before being called bugs.

The tracked baseline stores the fork revision, SHA-256 of sorted source paths and contents, and verified IDs. CI fails on source drift or a lost proof. For an intentional update, compare the old IDs with `coverage/three/baseline.txt`, review every loss, set the first line to the new submodule commit and replace `packages/three/scripts/three-baseline.txt`. Rerun the check and include the delta in the PR.

### Feature checklist

- [ ] Show a positive proof and a failing mutation with the same assumptions.
- [ ] Run on the pinned fork where feasible. Label adapted fixtures and runtime-only tests separately.
- [ ] Report newly verified and regressed declarations and remaining blockers.
- [ ] Record confirmed bugs here with revision, reproducer, expected and actual behavior, and fix status.

## What the checker established in math

| Three.js revision                                                                             | Verified declarations | Scope added                                                                                      |
| --------------------------------------------------------------------------------------------- | --------------------: | ------------------------------------------------------------------------------------------------ |
| [8e56c33](https://github.com/bhouston/three.js/tree/8e56c33e070547a70dd3a4feb590bca418d6c580) |             134 / 556 | Scalar functions, class methods, mutation, aliasing and calls                                    |
| [0152311](https://github.com/bhouston/three.js/tree/0152311c8cbd063ed33b6bbdc0b3e3df6d5bbbfc) |             252 / 556 | Matrix storage, geometry, vector transformations, rounding, scalar helpers and interpolation     |
| [5533c77](https://github.com/bhouston/three.js/tree/5533c7782393d1eb88f0c6d4f1e2ce5dbe19459c) |             301 / 556 | Array transfers, component switches, bounded loops, guarded writes and alias repairs             |
| [654a2c3](https://github.com/bhouston/three.js/tree/654a2c30ea2a337a4c6d7c0e31b077a9d73126b9) |             311 / 556 | Harmonic sampling, angle conversions, normal and direction transforms, ray and sphere transforms |
| [8c66767](https://github.com/bhouston/three.js/tree/8c667672d9df22571ce2b1945170a9d9ea3203ed) |             313 / 556 | Bounded active-view searches                                                                     |
| [cd8a0dc](https://github.com/bhouston/three.js/tree/cd8a0dc9ee8f08a2a1f39c8d7e68accfd2f05ff8) |             323 / 556 | Quaternion updates with explicit callback effects                                                |
| [6a5ea2d](https://github.com/bhouston/three.js/tree/6a5ea2d54d6ff6201823f63aa0a8ec23a4e5a7f5) |             331 / 556 | Private temporary vectors and Bézier endpoints                                                   |
| [462459e](https://github.com/bhouston/three.js/tree/462459ed1bf0cd9628c34c784a8015884c1d2c8e) |             340 / 556 | Branches, snapshots, matrix inversion and coefficient loops                                      |
| [8628270](https://github.com/bhouston/three.js/tree/86282700e817c85b8dc3ce380afdac269ef331e5) |             344 / 556 | Order-sensitive Euler methods                                                                    |
| [9141713](https://github.com/bhouston/three.js/tree/9141713b4f1d67a6c04bb2b29eca90ca7bb83d1b) |             347 / 556 | Fixed-size interpolation buffers and finite time spans                                           |

At 2ee7771, the math count reached **360 of 556** with 1,860 postconditions.

At 9141713, RattleScript verified **347 of 556 declarations (62.4%)** with zero diagnostics. These declarations carry 1,795 postconditions. The other 209 declarations remain unverified. The check runs in batches to bound the solver's memory use. For expensive square-root expressions, the checker can first ask whether a contradiction follows from the Boolean structure alone. It falls back to the full query when that cannot establish the proof.

A passing declaration satisfies its written postconditions for inputs meeting its preconditions under the model below. Some contracts verify a formula component by component. Stronger checks ask independent questions, such as whether interpolation returns its endpoint, whether a result lies in range or whether a method still works when an input doubles as the output. Proving the formula alone can miss all three.

## Fixes in the annotated fork

### A destination overwrote a live input

| Methods                     | What went wrong                                                                                                                                                           | Change and evidence                                                                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Line3.at`                  | For endpoints (1, 2, 3) and (5, 6, 7), writing the midpoint into the start returned (4, 4, 4) instead of (3, 4, 5). The last addition read the scaled delta as the start. | [Use lerpVectors](https://github.com/bhouston/three.js/commit/d197f0129755e55b4b0407ee66fca1d171d47634). Originally observed at runtime. With the coordinates supplied, RattleScript selected the start as the failing target. The corrected component contracts pass. |
| `Ray.at`                    | Copying the origin into the direction destroyed the direction before scaling it.                                                                                          | Evaluate all three arguments to `target.set` before writing. Same discovery sequence as the line case. The solver selected the direction.                                                                                                                              |
| `Line3.closestPointToPoint` | The final interpolation repeated the destructive delta calculation when the target was the start.                                                                         | Delegate to the corrected `at`. Earlier runtime evidence covers this path. The full projection remains outside the proof.                                                                                                                                              |
| `Ray.closestPointToPoint`   | The target held an intermediate displacement, so reusing the origin or direction could change the projection and final addition.                                          | Compute the projection using a scratch vector and call `at` on the forward path. The complete branch logic remains unverified.                                                                                                                                         |
| `Line3.set`, `Line3.copy`   | `line.set(line.end, line.start)` collapsed a segment to a point. A source line whose end is the destination start has the same problem.                                   | [Save the second vector's coordinates](https://github.com/bhouston/three.js/commit/8e56c33e070547a70dd3a4feb590bca418d6c580) before writing the first. Delegate copy to set. RattleScript exposed the overlap and verified the fix.                                    |
| `Ray.set`, `Ray.copy`       | Writing the origin first destroyed an input direction shared with that origin.                                                                                            | Snapshot direction coordinates, then write the two vectors. Copy delegates to set. RattleScript checked the same entry-value guarantees across calls.                                                                                                                  |

For the setters, the receiver must have two distinct destination vectors. A single object cannot simultaneously store two different values. Arguments may refer to either destination. The key contract is `Object.is(this.end.x, old(end.x))`. Without `old`, the comparison can read the same overwritten coordinate twice. For numbers, `Object.is` accepts a copied NaN and detects a change between positive and negative zero. Object identity uses `===`.

### Floating-point interpolation lost exact endpoints

[The endpoint patch](https://github.com/bhouston/three.js/commit/265c8e640ca0cc7d49a8105fe31ac0fe31cb8d6e) selects the endpoint before evaluating arithmetic that could overflow or round away the answer.

| Methods                                                                                                    | Failure                                                                                                                                                                                      | Fix                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Vector2`, `Vector3`, `Vector4` methods `lerp` and `lerpVectors`, plus `Color.lerp` and `Color.lerpColors` | For a component going from 1e16 to 1 at weight 1, subtraction rounds to −1e16 and the sum becomes 0. Opposite extreme finite inputs can overflow the difference and produce NaN at weight 0. | Return the chosen component directly at 0 and 1. Preserve the original evaluation order elsewhere. RattleScript confirmed the supplied cancellation example and checked the new branches. |
| `MathUtils.mapLinear`                                                                                      | Mapping 1 from [0, 1] to [1e16, 1] loses the final 1. A large intermediate product can also overflow before division.                                                                        | Return the matching output endpoint directly. The contract requires an increasing input interval.                                                                                         |
| `MathUtils.inverseLerp`                                                                                    | For opposite finite extremes, both differences at the upper endpoint can overflow. Infinity divided by infinity gives NaN.                                                                   | Handle equal bounds and the first endpoint as 0, then the second endpoint as 1.                                                                                                           |

The separate scalar `MathUtils.lerp` uses weighted terms and has a finite-input endpoint proof with `===`. That proof does not require signed-zero preservation. No general interpolation error bound has been established.

## Independent property review (#110)

At [a0914b2](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/Sphere.js), a sphere centered at the origin with radius `1e200` accepts the point `(2e200, 2e200, 2e200)`. Every coordinate alone exceeds the radius. Both the squared distance and the squared radius overflow to infinity, so the existing formula contract passes. The suggested axis bounds fail directly on the fork's `Sphere.containsPoint` and Node reproduces the result. This bug remains open.

Run `pnpm exec tsx packages/three/scripts/check-three-regressions.ts` to repeat that check and the previously reported `inverseLerp` failure. The latter extracts the unchanged declaration and original JSDoc from MathUtils. Its formula contract verifies, then the suggested symmetric midpoint requirement fails with result 0 instead of 0.5. These checks add two counterexamples to CI and no new verified declarations. They leave fork contracts unchanged.

The same script samples the following properties on the fork at runtime. These samples do not establish general proofs.

| Operation            | Sample and criterion                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normalize            | Vector (0.3, 0.4, −0), unit length within 1e-12                                                                                                         |
| Copy and clone       | Same components including signed zero, distinct clone                                                                                                   |
| Invert and transpose | Nonsingular upper triangular matrix with diagonal (2, 3, 1) and one off-diagonal 1, product with inverse within 1e-12 per entry, exact double transpose |
| Array round trip     | Ordinary array at offset 1, exact components and unchanged first and last cells                                                                         |
| Add then subtract    | Distinct vectors with components in [−1, 1], absolute error at most 1e-15 per component                                                                 |

## Additional counterexamples at 0152311

We checked temporary copies of the sources with the relevant alias restriction replaced by the listed input and with entry values in the expected result. The checker read JavaScript source without executing Three.js. A precondition that excludes an overlap limits a proof. It does not repair that overlap.

| Affected methods                             | Counterexample and cause                                                                                                                                                | Status at this revision                                                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Triangle.getMidpoint`                       | Set the x coordinates of a, b, c to 1, 2, 0 and write to c. The partial sum overwrites c with 3. Adding c again gives 6 and the returned coordinate is 2 instead of 1.  | RattleScript confirmed the failure. The contract excludes c. A separate patch saves the partial sum.                                                                           |
| `Triangle.set`, `Triangle.copy`              | When the second input is the first destination, writing 0 into the first vector destroys the second input's 1. The third input can also overlap an earlier destination. | Proven with restrictions on later inputs. Snapshot later coordinates before the first copy to lift the restrictions.                                                           |
| `Box2.set`, `Box3.set`, both `copy` methods  | The incoming maximum is the destination minimum. Copying a minimum of 0 destroys the previous maximum of 1.                                                             | Restricted. Save the incoming maximum first.                                                                                                                                   |
| `Box2.translate`, `Box3.translate`           | Translate [1, 3] by its minimum. The offset becomes 2 before the upper addition, giving 5 instead of 4.                                                                 | Restricted. Read the offset once.                                                                                                                                              |
| `Box2.expandByVector`, `Box3.expandByVector` | Expand [1, 3] using its minimum. Subtraction changes the expansion to 0, leaving the maximum at 3 instead of 4.                                                         | Restricted. Save the expansion before subtracting.                                                                                                                             |
| `Box2.union`, `Box3.union`                   | The receiver has inverted bounds [1, 0] and the other box is [0, 1]. Its maximum shares the receiver minimum. The first write changes 1 to 0, losing the upper bound.   | Restricted. This witness uses an empty receiver. Read the second maximum before updating the minimum.                                                                          |
| `Plane.setFromNormalAndCoplanarPoint`        | Pass the old normal (0, 1, 0) as the point and (1, 0, 0) as the new normal. Copying first makes the constant −1 instead of zero.                                        | Restricted. Compute the dot product before copying. The comparison must refer to the original point.                                                                           |
| `Line3.applyMatrix4`                         | Both endpoints refer to the same vector at x = 1. Translating by +1 transforms it twice, yielding 3 instead of 2.                                                       | Restricted to distinct endpoints. Transform a shared vector once.                                                                                                              |
| `MathUtils.smootherstep`                     | With x = 0.999999, min = 0, max = 1, RattleScript refuted `result <= 1` and returned 1.0000000000000018.                                                                | Open. Current contracts prove endpoint behavior and the rounded polynomial. A range guarantee would require a change such as clamping, with a decision about NaN and overflow. |

## Repairs after the counterexamples

[Three.js 5533c77](https://github.com/bhouston/three.js/commit/5533c7782393d1eb88f0c6d4f1e2ce5dbe19459c) incorporates the following changes on the annotated fork. The preceding table preserves the status at the revision that exhibited the failures.

| Methods                                                             | Change and checked guarantee                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Box2` and `Box3` setters, copies, translation, expansion and union | Save the maximum, offset or expansion before modifying the minimum. Copies delegate to the setter. RattleScript checked the original-input component guarantees without the restrictions on source overlap. The two destination vectors must still be distinct.                                                                     |
| Both boxes' `clampPoint`                                            | Evaluate each clamped coordinate before writing the target. Both bounds are read through `old` in the contract. Either bound can now receive the result.                                                                                                                                                                            |
| `Triangle.set`, `copy`, `getMidpoint`                               | Snapshot the second and third vectors for set, delegate copy, and evaluate the three sums before writing the centroid. The centroid proof now allows any vertex as output.                                                                                                                                                          |
| `Plane.setFromNormalAndCoplanarPoint`, `projectPoint`               | Compute the constant or distance first and evaluate projection coordinates before writing. The proofs allow the old normal as the supplied point or destination.                                                                                                                                                                    |
| `Line3.applyMatrix4`                                                | Transform the start, then transform the end only if it is a different object. The first component equations also cover the shared endpoint.                                                                                                                                                                                         |
| `Sphere.clampPoint`                                                 | With radius 1, center (0, 0, 0), point (2, 0, 0) and the center as output, the original outside branch returned x = 0 instead of 1. RattleScript confirmed the error. Compute the displacement before writing and set all coordinates together. The new proof covers both branches and the shared target.                           |
| `Matrix3.transposeIntoArray`                                        | When the array is the matrix storage and cells 1 and 3 hold 1 and 2, the first write destroyed the 1 needed later. RattleScript found that cell 3 became 2. Saving the three coordinates that would be overwritten proves every transposed cell for shared and separate storage. Separate storage also leaves the source unchanged. |
| `MathUtils.smootherstep`                                            | Clamp the rounded polynomial to [0, 1]. RattleScript checked the exact clamped formula and the independent range guarantee for every non-NaN result. An infinite difference can still make normalization produce NaN.                                                                                                               |

## Harmonic sampling and angle conversions at 654a2c3

The [harmonic sampling change](https://github.com/bhouston/three.js/commit/654a2c30ea2a337a4c6d7c0e31b077a9d73126b9) addresses the output overlap previously found on the separate math branch. Both `SphericalHarmonics3.getAt` and `getIrradianceAt` wrote to the target while still reading coefficients. Reusing any of coefficients 1 through 8 could corrupt the sum. The fork computes the weights and evaluates all three weighted sums before the single write. RattleScript checked the rounded expressions against the original coefficients with no target exclusions. This establishes the evaluation order and preservation of inputs until their last read. It does not establish the physical accuracy of the coefficients.

This pass also added 77 postconditions across 11 matrix methods, including element equations and guarantees that input arrays remain unchanged where required. The degree and radian conversions check signed zero, the half-turn conversion and the rounded scaling expression. `Quaternion.angleTo`, `Vector3.applyNormalMatrix`, `Vector3.transformDirection`, `Ray.applyMatrix4` and `Sphere.applyMatrix4` now have checked contracts. For expensive preconditions the checker first tries a concrete satisfying input. That input is used only to establish that the preconditions admit a solution. All postconditions are checked with symbolic inputs.

## Solver measurements at a0914b2

Run `pnpm exec tsx scripts/benchmark-solver.ts` for three fresh processes per workload, each checking once cold and once in the same verification session. Concurrency is one. For individual attempts use `pnpm rts check --trace-solver --isolated --float64 submodules/three.js/src/math/Box3.js`. The JSON lines on stderr include the arguments, lowered location, declaration, goal ordinal, strategy, timeout and outcome. A sample or retry can find a witness only. A Boolean fallback requires the full solver check. An inconclusive full query cannot establish a proof.

Local medians before and after simplifying isolated formulas and trying Boolean contradictions for trigonometric calls, with unchanged timeout budgets. The mixed control does not use either optimization. Host load varies, so these are observations from this run.

| Workload          | Cold ms     | Cold attempt p50 / p95 ms     | Warm ms   | Peak MiB through warm run | Proofs reused |
| ----------------- | ----------- | ----------------------------- | --------- | ------------------------- | ------------- |
| Box3 and Sphere   | 6941 → 5150 | 1.62 / 16.82 → 1.31 / 9.36    | 293 → 189 | 608 → 597                 | 30/30         |
| Mixed samples.rts | 650 → 511   | 2.52 / 216.92 → 2.38 / 186.63 | 82 → 48   | 420 → 411                 | 2/2           |

No final inconclusive queries, new direct proofs or new bugs were observed. Warm runs made no solver attempts. The benchmarks cover the annotated methods in these two fork files and the mixed array sample only.

## Active camera counts

`FrustumArray.containsPoint` and `intersectsSphere` now have verified contracts for a pool of two six-plane frustums with zero, one or two active views. The result must agree with the disjunction of the active views’ plane tests. A cached inactive view cannot change it. A negative verifier fixture deliberately scans the whole pool and fails this guarantee. No Three.js defect was found in these two methods. Larger pools and initialization from cameras remain outside these contracts.

## Quaternion notifications

Ten more quaternion methods, including multiplication in both orders, are verified subject to `@requires preservesState( this._onChangeCallback )`. The callback must return normally and preserve the modeled fields and method bindings. The empty prototype alone cannot establish this requirement because applications can replace it. The checker rejects wrappers that fail to carry the same obligation. These proofs say nothing about the correctness of arbitrary user callbacks.

### Notification permissions (#115)

`tests/effect-permissions.test.ts` extracts the pinned Quaternion setter into an adapted class with a callback authorized to write only `this.count`. Its component postconditions hold even with an arbitrary new count. A replacement writing `_x` through a captured receiver is rejected. Running the unmodified fork with both replacements confirms that the second changes the requested x value from 1 to 9. This violates the notification assumption and is not a new fork bug. No additional fork declarations are counted.

## Box construction and Bézier slopes

RattleScript found the same aliasing bug in `Box2.setFromCenterAndSize` and `Box3.setFromCenterAndSize`. Let the center, size and lower bound be the same vector of ones and use a distinct upper bound. Writing the lower bound first changed the center to 0.5 on each axis. The upper bound became 1 instead of 1.5. Both methods now snapshot the center before updating either bound. The contracts still require distinct lower and upper bound vectors, since one vector cannot hold two different results.

In `Box3`, the existing `_vector` is passed to an external `getVertexPosition` implementation. The verified methods use the private `_v0` instead. This avoids assuming that a vector passed to an external callback remains private.

The proofs assume that a declared temporary object stays private and that no callback reenters while it is in use. Each read must follow initialization during the call.

RattleScript also refuted the endpoint slope guarantee for the internal helper `cubicBezierSlope(0, 0, 0, 1e308, -1e308)`. Subtracting the two distant controls overflows. Multiplication by the zero weight then gives NaN instead of the expected slope of zero. The fork evaluates the endpoint derivative directly at 0 and 1, and preserves the original formula elsewhere. Both endpoint derivatives and the cubic value helper's finite-input endpoints were checked. This does not establish that ordinary public interpolation calls can reach this extreme input.

### Endpoint projection at extreme scales

For a line from the origin to `(x, 0, 0)`, projecting the end onto the segment should give parameter 1 and the end itself whenever x is finite and nonzero. We checked `line.closestPointToPointParameter(line.end, true)` and `line.closestPointToPoint(line.end, true, new Vector3())` with a fresh output vector.

| x      | Parameter | Closest point   | Cause                                                                        |
| ------ | --------- | --------------- | ---------------------------------------------------------------------------- |
| 1      | 1         | (1, 0, 0)       | Control case                                                                 |
| 1e200  | NaN       | (NaN, NaN, NaN) | The projection and squared length both overflow, giving Infinity / Infinity. |
| 1e-200 | 0         | (0, 0, 0)       | The squared length rounds to zero, selecting the degenerate segment branch.  |

These runtime failures are independent of the earlier alias fix. The clamped parameter contract excludes a NaN quotient for nonzero squared length. The zero-length branch describes the computed squared length, which can vanish for a nonzero displacement. The regression script exercises all three cases.

### Flat time tangents in Bézier interpolation

The public `BezierInterpolant.evaluate` can return a value far from the curve near a horizontal time derivative. Use a scalar track with times and values both equal to `[0, 1]`. Set `outTangents` to `[0, 1 / 3, 0, 0]` and `inTangents` to `[0, 0, 0, 2 / 3]`. The control points give time `x(s) = s³` and value `y(s) = s` up to rounding. At time `2 ** -21`, the expected value is `2 ** -7` (0.0078125). With either Float32Array or Float64Array storage, the fork returns `2 ** -21` (about 0.000000477).

The initial parameter estimate equals the query time. Its time derivative is `3 * 2 ** -42`, below the solver's `1e-10` cutoff. The Newton loop exits with a large residual relative to the query. At time 0.0001 the same curve exhausts its eight iterations and returns about 0.06439 instead of 0.04642. A bracketed fallback could handle both cases. The runtime check in `check-three-regressions.ts` exercises the first case and a control at time 0.125. This is a runtime finding. A separate abstract loop counterexample did not establish a failure of the parameter range.

## Branches, early returns and fixed loops

RattleScript now follows each branch with its own record of writes and merges values through object aliases. An early return bypasses subsequent writes. The `@snapshot` tag names an expression evaluated at method entry. Snapshots can refer to earlier snapshots, so matrix contracts can name minors and cofactors without repeating them or assuming their values.

- **Box intersection.** In `Box2.intersect` and `Box3.intersect`, let `this.min` and `box.max` be the same vector with x = −0. Give `box.min` x = +0 and `this.max` x = 1. The first update computes max(−0, +0), changing the second input to +0. The upper bound then becomes +0 instead of −0. The geometric extent is unchanged, but `Object.is` detects the lost sign. The fork reads the incoming maximum before either update. RattleScript checked both the component equations and the empty-box fallback for non-NaN bounds and distinct destination vectors.
- **Matrix inversion.** The contracts for `Matrix3.invert`, `Matrix4.invert` and `Matrix3.getNormalMatrix` check each output cell against the rounded cofactor calculation. When the computed determinant is zero, the result must be the zero matrix. These checks do not establish that a floating-point product with the original matrix is exactly the identity or bound error for ill-conditioned inputs.
- **Projection and normalization.** The proofs for `Vector3.projectOnVector` and `Quaternion.normalize` distinguish the zero denominator or norm from the regular calculation. Quaternion normalization still requires a state-preserving notification.
- **Harmonic coefficients.** `SphericalHarmonics3.zero` permits repeated coefficient references. The `scale` contract requires nine distinct vectors. If a caller replaces the second coefficient with the first and scales by 2, an initial coordinate of 1 becomes 4 instead of 2. RattleScript confirmed the double update. The constructor creates distinct vectors. The contract records that requirement for externally modified arrays.

## Inference on a strided box scan

At a0914b2, `Box3.setFromArray` advances three positions per iteration. In the [integer traversal model](../../tests/strides.test.ts), the original guard allows an out-of-bounds read on incomplete vertices. A final index of 3 for length 1 invalidates the old inclusive bound. The checker proves alignment and an overshoot of at most two positions instead. Requiring a multiple of three or guarding the third coordinate proves all three reads safe. The emitted guarded scan consumes zero elements for lengths 0–2 and three for lengths 3–4. The model omits box mutation and adds no direct proof of the fork method.

## Interval search and prefix checks (#112)

A linear reference search proves termination, a prefix of positions at most `t`, and a first greater position or end sentinel. For eleven integer queries on eight sorted keys, the emitted reference agrees with the pinned `DiscreteInterpolant.evaluate` on the clamped sample index. This comparison exercises the inherited search at runtime. The original labeled forward and reverse scans, cache updates, binary partition invariant, unsigned midpoint arithmetic and termination across those paths remain unverified.

Run `pnpm exec vitest run tests/strides.test.ts tests/inferred-loops.test.ts`. Separate synthetic cases cover nested scans, early returns, a maximum reduction and a quantified transformation check on two read-only arrays. Skipping the first output comparison loses the prefix invariant. This abstract counterexample does not establish a new Three.js bug.

## Euler angle and order preservation

RattleScript now treats explicitly declared string fields and parameters as opaque values. It can check strict equality, copying and entry values without enumerating the six standard orders. The contracts for `Euler.set`, `copy` and `setFromVector3` check the returned receiver, each angle with `Object.is`, and the order. They assume the change callback preserves state. The supplied or defaulted order is the parameter value at entry. The proof of `equals` requires agreement on all three angles and the order, using JavaScript strict equality.

A deliberately incomplete equality check in a checker fixture admits a counterexample with matching angles and unequal orders. The annotated Three.js implementation passed. These proofs do not establish that an order is valid or that rotation conversions are correct.

## Overflow in linear interpolation at extreme finite times

The original `LinearInterpolant.interpolate_` used `(t - t0) / (t1 - t0)`. A contract that restates this formula passes even when the formula is wrong. We instead asked RattleScript to prove an independent midpoint value for the first component. With `t0 = -1e308`, `t1 = 1e308`, `t = 0` and samples `[0, 0, 0]` and `[1, 0, 0]`, the solver rejected the expected value 0.5. A second check proved the original result was 0. The denominator overflows to positive infinity while the numerator remains finite.

The [fork fix](https://github.com/bhouston/three.js/commit/9141713b4f1d) keeps the original operation order for finite spans. When the span is nonfinite, it halves each time coordinate before subtraction. RattleScript verified the corrected first component at three positions.

| Time   | Expected and verified |
| ------ | --------------------- |
| -5e307 | 0.25                  |
| 0      | 0.5                   |
| 5e307  | 0.75                  |

`pnpm check:three` runs these independent obligations on temporary copies of the pinned method with specialized JSDoc. The other components are unconstrained. Separate queries let the solver simplify exact inputs. A combined conditional formulation exceeded the solver budget. These checks add no declarations to the coverage count.

The general contracts cover one interval between two three-component samples in stable, disjoint Float64Array views. They verify the returned buffer, exact component expressions and static index bounds. The checker expands the inherited call from `DiscreteInterpolant.interpolate_` to `Interpolant.copySampleValue_` and verifies its preconditions. Both passed. The linear formula proof gives no general error bound. Public `evaluate`, overlapping views, Float32Array rounding, other strides and arbitrary sample counts remain outside these proofs.

## Related fixes on separate Three.js branches

The following changes were located in parallel Three.js work. They have earlier runtime evidence or code-review evidence. They are excluded from the count of defects discovered by RattleScript unless a formal counterexample is described above.

- [Line and ray patch](https://github.com/bhouston/three.js/commit/8c6e6b6407f8f69f46aac02c0a8f051d8c28eb74) also delegates the optional ray output in `Ray.distanceSqToSegment` to `at`. Copying the origin first can overwrite a direction used as output.
- [Math target patch](https://github.com/bhouston/three.js/commit/2bcde1b8493b2924dda60e1e34d0c52b3cc2ed08) contains the remaining changes in this table.

| Methods                                                             | Input destroyed by a write                                                                     | Separate fix                                                                                           |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `Box2.clampPoint`, `Box3.clampPoint`                                | Copying the point into either bound loses the clamp limit.                                     | Compute all clamped coordinates before calling set.                                                    |
| `Plane.projectPoint`                                                | Copying into the normal changes the distance and projection.                                   | Evaluate the distance and projected coordinates before writing.                                        |
| `Sphere.clampPoint`                                                 | Copying an exterior point into the center destroys the reference for the radial offset.        | Compute the scaled displacement separately, then add it to the original center.                        |
| `Triangle.getMidpoint`, `Triangle.getNormal`                        | The midpoint loses c. The normal calculation can lose a or b before computing the second edge. | Save the partial sum or the other edge first.                                                          |
| `Triangle.getInterpolation`, `Triangle.getInterpolatedAttribute`    | Clearing the target can erase a vertex value or the barycentric weights.                       | Form the weighted result per coordinate or snapshot the three weights before clearing.                 |
| `SphericalHarmonics3.getAt`, `getIrradianceAt`                      | Reusing coefficients 1 through 8 overwrites a term before accumulation reaches it.             | Accumulate in a scratch vector, then copy out.                                                         |
| `LineCurve` and `LineCurve3`, including `getPoint` and `getPointAt` | Copying the second endpoint into the first before subtraction loses the first point.           | Interpolate with lerpVectors.                                                                          |
| `Capsule.getCenter`, `OBB.clampPoint`                               | The capsule loses its start. The oriented box loses half sizes.                                | Use addVectors for the capsule and finish the three clamped projections before writing the box result. |

## Verification model and remaining gaps

- The class and method work projects tagged JavaScript into scalar proof obligations. Calls use declared implementations and check preconditions at the point of use. Imported modules are read as source. Dynamic dispatch, proxies, getters with side effects and arbitrary callbacks are outside this model.
- The mutation and alias work tracks ordered field writes, entry snapshots, reference identity and shared storage. It assumes stable object references. Matrix proofs use declared lengths and ordinary dense writable arrays of numbers. They exclude typed-array coercions and arbitrary dynamic indexing.
- The numeric work models binary64 arithmetic, signed zero, NaN, infinities, integer rounding and numeric fallback. Square root is assumed correctly rounded. Sine, cosine, acos and atan2 are deterministic abstract functions with library constraints. Matching expressions do not establish trigonometric accuracy, real-number identities or exact unit length.
- The geometry, vector and matrix work checks component equations, bounds, copies, transforms, transposes, products and caller-visible effects. An inconclusive solver result is neither a proof nor a counterexample. The checker counts declarations with all stated obligations discharged. The math and non-math tallies count top-level function declarations and methods of top-level classes including static methods, and report accessors separately. The 3,909-declaration inventory instead includes accessors and excludes static members. Both exclude constructors and nested functions.

Array transfers cover supplied dense numeric arrays at the declared width and zero offset. Default array allocation and arbitrary offsets remain outside these proofs. Frustum contracts assume six stable plane references. The checker expands fixed-size scans, checks valid numeric component selectors and tracks guarded writes. A formula involving abstract trigonometric results should be read under the library assumptions.

## Coverage by file at 9141713

| Source under `src/math`                       | Verified / total | Postconditions |
| --------------------------------------------- | ---------------: | -------------: |
| `Box2.js`                                     |          18 / 22 |             61 |
| `Box3.js`                                     |          18 / 34 |             81 |
| `Color.js`                                    |          15 / 37 |             57 |
| `ColorManagement.js`                          |            0 / 3 |              0 |
| `Cylindrical.js`                              |            4 / 5 |             18 |
| `Euler.js`                                    |           4 / 13 |             16 |
| `Frustum.js`                                  |            2 / 9 |              2 |
| `FrustumArray.js`                             |            2 / 9 |              2 |
| `Interpolant.js`                              |            1 / 5 |              4 |
| `Line3.js`                                    |           9 / 13 |             38 |
| `MathUtils.js`                                |           8 / 23 |             27 |
| `Matrix2.js`                                  |            3 / 3 |             19 |
| `Matrix3.js`                                  |          19 / 25 |            201 |
| `Matrix4.js`                                  |          26 / 37 |            417 |
| `Plane.js`                                    |          14 / 21 |             48 |
| `Quaternion.js`                               |          17 / 32 |             67 |
| `Ray.js`                                      |           7 / 20 |             37 |
| `Sphere.js`                                   |          12 / 20 |             33 |
| `Spherical.js`                                |            5 / 6 |             20 |
| `SphericalHarmonics3.js`                      |           5 / 14 |             65 |
| `Triangle.js`                                 |           5 / 22 |             26 |
| `Vector2.js`                                  |          46 / 51 |            123 |
| `Vector3.js`                                  |          59 / 74 |            217 |
| `Vector4.js`                                  |          44 / 49 |            202 |
| `interpolants/BezierInterpolant.js`           |            2 / 4 |              6 |
| `interpolants/CubicInterpolant.js`            |            0 / 2 |              0 |
| `interpolants/DiscreteInterpolant.js`         |            1 / 1 |              4 |
| `interpolants/LinearInterpolant.js`           |            1 / 1 |              4 |
| `interpolants/QuaternionLinearInterpolant.js` |            0 / 1 |              0 |

The remaining gaps include callbacks with unknown effects, Euler rotation conversions, overloaded arguments, escaping or reentrant temporary objects, branches returning different objects, general typed buffer access and loops without a proven bound. The two verified declarations in BezierInterpolant.js are internal helpers. The three new interpolation proofs cover internal methods. Public interval selection in `evaluate` remains unverified.

## Beyond math

At [8a84c36](https://github.com/bhouston/three.js/tree/8a84c36a6b02), the first pass outside math verified **17 of 3,241 functions and methods** with 53 postconditions. The scanner counts top-level JavaScript functions and methods of top-level classes throughout `src`. The math tally stays separate. A verified method can have a narrow input domain.

| File                           | Verified / total | Postconditions | What was checked                                                               |
| ------------------------------ | ---------------- | -------------- | ------------------------------------------------------------------------------ |
| `core/Layers.js`               | 8 / 8            | 11             | Membership, intersection, changing one bit and preserving unrelated bits       |
| `cameras/PerspectiveCamera.js` | 3 / 12           | 5              | Film dimensions, landscape width, portrait height and the focal-length formula |
| `animation/AnimationAction.js` | 3 / 30           | 5              | Scheduling preserves local time, plus effective weight and time scale reads    |
| `animation/KeyframeTrack.js`   | 1 / 16           | 2              | Two times and six values give a value size of three                            |
| `animation/PropertyMixer.js`   | 2 / 13           | 30             | All writes and untouched components for two three-component mixing layouts     |

### Layer 31 has two numeric representations

Stronger trial contracts asked whether `set` always stores the signed shift and whether `enable` always stores an unsigned word. RattleScript rejected both with initial mask zero and layer 31. The first method stores 2147483648 and the second stores −2147483648. Both represent the same bit. The membership contracts passed, so the fork keeps the behavior. Compare masks after `>>> 0` when unsigned equality is intended. We corrected the `disable` parameter description, which said “enable”.

### Cancellation during image decoding (#118)

At [a0914b2](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/loaders/ImageBitmapLoader.js#L175-L224), `ImageBitmapLoader.abort()` aborts the fetch signal. Once decoding has begun, resolving the decoder still puts the bitmap in the enabled cache and fulfills `loadAsync`. This is a limit of fetch cancellation. The documented guarantee covers ongoing fetches, so this observation does not establish a violation of the loader contract.

Run `pnpm exec vitest run tests/async.test.ts`. The runtime test calls the actual loader with controlled fetch and decoder promises. It aborts after decoder entry and before resolving the decoder, without timers or rendering. A separate adapted task checks the stronger rule that publication must stop after abort. Rechecking the captured signal after suspension verifies, while a pre-suspension check alone fails. A deterministic cancellation test confirms that cleanup runs and no publication occurs. The model assumes one event loop with interference only at suspension, monotone cancellation and no shared memory. No loader method gains direct proof coverage.

### Limits of camera and animation proofs

RattleScript reads the imported angle conversion constant and treats tangent as a deterministic abstract function. The focal-length proof checks the expression and the call to `getFilmHeight`. It gives no accuracy bound for tangent. Proving the arctangent precondition for effective field of view exceeded the solver budget.

For `startAt` the checker models numeric fields, excluding an initially null start time. Wider symbolic length claims for `getValueSize` timed out. The checked case describes a two-key vector track. Both mixer proofs assume a stable 15-cell Float64Array and source offset zero. The destination begins at 3 for ordinary mixing and 12 for additive mixing. Each contract checks three updated cells and twelve unchanged cells. An overlapping copy in a negative checker fixture violated the original-value contract. This establishes that the checker observes write order. We found no corresponding violation in the two checked mixer layouts.

### Second wave outside math

At [fe7b821](https://github.com/bhouston/three.js/tree/fe7b82131b5d96c7e8052ec08293e0cfb0b95b2b), the combined non-math coverage reached **40 of 3,241 functions and methods** with 183 postconditions, plus **6 of 359 accessors** with 8 postconditions. Accessors have a separate denominator so that the earlier method counts remain comparable.

| New file                        | Verified / total  | Postconditions | What was checked                                                                |
| ------------------------------- | ----------------- | -------------- | ------------------------------------------------------------------------------- |
| `core/BufferAttribute.js`       | 13 / 31 methods   | 117            | Selected values, receiver identity and all eight cells after each operation     |
| `extras/core/Interpolations.js` | 10 / 10 functions | 13             | Exact endpoints of three exported curves and formulas for seven basis functions |
| `lights/PointLight.js`          | 2 / 2 accessors   | 2              | Power and intensity conversion formulas                                         |
| `lights/SpotLight.js`           | 2 / 2 accessors   | 2              | Power and intensity conversion formulas                                         |
| `lights/RectAreaLight.js`       | 2 / 2 accessors   | 4              | Overflow handling and preservation of both dimensions                           |

The original attribute contracts assumed a stable Float64Array with two four-component vertices, index 1 and normalization disabled. Generic component access selects component 2. The checks cover reads, scalar writes, and XY, XYZ and XYZW writes. No neighboring component was corrupted under those assumptions. The six multi-component write proofs now cover symbolic layouts as described above. The read and scalar write checks retain their fixed layouts.

### Spline cancellation and signed zero

We asked whether the original `CatmullRom(t, p0, p1, p2, p3)` always returns the exact selected control point at each endpoint. RattleScript rejected the claim even with small finite inputs.

| Arguments             | Original result     | Required result |
| --------------------- | ------------------- | --------------- |
| `(1, 0, 1, 0.1, 0)`   | 0.09999999999999987 | 0.1             |
| `(1, 0, 1e16, 1, 0)`  | 4                   | 1               |
| `(0, 0, 1e308, 0, 0)` | NaN                 | 1e308           |

At the upper endpoint, rounding prevents the cubic terms from cancelling exactly. At the lower endpoint, overflow creates an infinite coefficient that is multiplied by zero. The quadratic and cubic Bézier functions also lost the sign of a first control point of −0 when the remaining points were 1 and `t` was zero. RattleScript established a result of +0 for both. This difference is observable with `Object.is` and reciprocal arithmetic.

The fork now returns the corresponding control point directly at zero and one. Both endpoint contracts pass for each exported function. The interior calculations are unchanged. There is no proof of a general interpolation error bound.

### Rectangular light power overflow

A formula contract alone would allow the original intermediate overflow. We checked the actual getter and setter against independently arranged finite expressions. The checker confirmed both original results and both repaired values.

| Operation and finite inputs                              | Original     | Verified repair   |
| -------------------------------------------------------- | ------------ | ----------------- |
| Read power with intensity 1e308, width 2 and height 0.25 | +Infinity    | `5e307 * Math.PI` |
| Set power to 1e308 with width 1e308 and height 2         | Intensity +0 | `0.5 / Math.PI`   |

In the getter the product of intensity and width overflowed before height could reduce it. The repair multiplies the dimensions first when that intermediate overflows for finite factors. In the setter the area conversion factor overflowed and the division yielded zero. The repair divides by π and then each dimension in sequence when the scale overflows for finite inputs. The ordinary finite path keeps its operation order. The independent checks run in `pnpm check:three` alongside the interpolation cases, without counting the same declarations twice. Neither repair proves accuracy for every magnitude or eliminates underflow.

### An ancestor can become its own descendant (#121)

Run `pnpm exec tsx packages/three/scripts/audit-scene-traversal.ts`. At a0914b2, take two new `Object3D` instances, call `a.add(b)`, then `b.add(a)`. [Object3D.add](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/core/Object3D.js#L822) checks for a direct self-add but accepts this ancestor. Each node becomes the other's parent and child. Traversal from `a` visits `a, b, a` before the audit callback stops it. The callback never changes the graph. Without that stop, the child calls repeat until stack exhaustion. Rejecting ancestors before detaching or adding a child would prevent this case.

This is a runtime reproduction. The [mutual induction tests](../../tests/recursion.test.ts) prove parity over nonnegative integers, adding no direct scene traversal proofs. For `Object3D.traverse`, a decreasing subtree height requires finite acyclic child edges. A proof of exactly one visit per node also needs unique ownership or a visited set. Calls to user callbacks must preserve the child lists and the descent relation. Even a finite tree can exceed the JavaScript stack limit.

### Geometry indices, scene transforms and animation timing

At [f69644d](https://github.com/bhouston/three.js/tree/f69644dc618a70d2472602839940cf3d5a24660d), the non-math tally reached **55 of 3,241 functions and methods** with 241 postconditions. The six light accessors and math coverage were unchanged. No Three.js behavior change was required by this wave.

| File                           | New proofs | New postconditions | Guarantee                                                                                          |
| ------------------------------ | ---------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| `utils.js`                     | 3          | 3                  | Index-width threshold and the first minimum and maximum                                            |
| `core/BufferGeometry.js`       | 1          | 2                  | Both draw-range fields receive their supplied values                                               |
| `core/Object3D.js`             | 4          | 32                 | Local translations return the receiver, preserve its quaternion and apply the rotated displacement |
| `core/Timer.js`                | 5          | 15                 | Millisecond-to-second conversion, timescale and step state                                         |
| `animation/AnimationAction.js` | 2          | 6                  | Synchronization and stopping an inactive warp                                                      |

**Index scans.** For a stable dense numeric array, `arrayNeedsUint32` returns true exactly when some element is at least 65,535. Three.js reserves that boundary for primitive restart. The checker matches the complete loop structure, including the empty case, initial index, bounds and unit step. The solver checks the comparison against the specification for an arbitrary element. For `arrayMin` and `arrayMax` it checks the update of an arbitrary accumulator. This induction rule covers all ordinary array lengths. The extrema require no NaNs, return the corresponding infinity on empty input and retain the first of tied signed zeros. Negative fixtures changing `>=` to `>` or `<` to `<=` exposed the missing boundary and the changed zero sign respectively. Neither deliberate change is in Three.js. The draw-range proof does not validate caller-supplied bounds against the index buffer.

**Local transforms.** The checker expands the vector operations in `translateOnAxis`, `translateX`, `translateY` and `translateZ`. The generic axis can be the position vector. The proof uses entry coordinates, distinct position and quaternion objects, stable quaternion reads, a private temporary and immutable private basis vectors. It checks the binary64 formula. Unit quaternion validity, normalization, parent transforms and arbitrary overrides remain open.

**Timing.** The proof of `Timer.update` assumes a numeric timestamp and a null page-visibility handler. It checks the previous and current timestamps, scaled delta, accumulated elapsed time, and preservation of start time and scale. The browser clock and hidden-page path remain unchecked. The two new action proofs require null time-scale interpolation and restoration fields. They cover `syncWith` and `stopWarping` without an active warp. They make no monotonicity claim for arbitrary time inputs.

### Update-range stability across calls (#120)

`tests/array-stability.test.ts` extracts the fork's `BufferAttribute.clearUpdateRanges` body into a guarded scan with a wrapper. The checker rejects the stale read after the wrapper truncates the list. A fresh guard passes on the equivalent array fixture. Direct execution on the fork confirms a captured one-element list yields `undefined` at index zero after clearing. This is expected behavior. The unsafe scan is an adapted negative test, with no new fork bug or direct declaration coverage.

### Symbolic component writes (#111)

Run `pnpm exec vitest run tests/component-store.test.ts` against the pinned fork. A width-one strided store contract, `stridedFloat64(view, stride, offset + component, 1, index)`, checks the actual `BufferAttribute.setComponent` and `InterleavedBufferAttribute.setComponent` bodies for every complete row and legal component in the unnormalized case. It proves safe integer arithmetic, the destination address and preservation at arbitrary other backing-store positions. Both methods already had fixed-layout contracts, so this strengthens two proofs without adding declarations. An off-by-one address, a transient overflowing addition and a second write fail.

Runtime comparisons cover three (length, stride, offset, width) layouts (1, 1, 0, 1), (12, 6, 1, 3), and (35, 7, 5, 2), including nonzero byte offsets, Float32 rounding and normalized integer stores. Independent typed-array tests compare overlapping bulk copies with Node. These checks found no new fork bug.

### GPU buffer layout, interleaving and update ranges

At [5fbb93e](https://github.com/bhouston/three.js/tree/5fbb93e4050c13fc874f58dea9d743870955c57e), coverage outside math reached **77 of 3,241 functions and methods** with 427 postconditions, plus six accessors with eight postconditions. The complete scan covers **430 declarations and 2,230 postconditions** including math. The following rows describe additions since f69644d.

| File                                 | New proofs | New postconditions | Property                                                                                       |
| ------------------------------------ | ---------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| `renderers/common/BufferUtils.js`    | 3          | 11                 | Stride and total length alignment, sufficient space in the supplied units, and minimal padding |
| `core/InterleavedBufferAttribute.js` | 13         | 169                | Each read or write targets the intended component and preserves adjacent data                  |
| `core/BufferAttribute.js`            | 2          | 2                  | Append and clear update ranges in place                                                        |
| `core/InterleavedBuffer.js`          | 2          | 2                  | Append and clear update ranges in place                                                        |
| `textures/Texture.js`                | 2          | 2                  | Append and clear update ranges in place                                                        |

**Vector length units.** The previous description of `getVectorLength` promised a byte count without specifying the input unit. We asked RattleScript whether the result always covers `count * vectorLength * 4` bytes if vector length counts 32-bit components. The checker rejected it with one vector of length five. A separate proof established that `getVectorLength(2, 4)` returns 16. Two four-component float32 vectors need 32 bytes. The function rounds each input length to a multiple of four and the total to a multiple of sixteen. It performs no component-to-byte conversion. The fork now states that the input and output use the same units. We found no renderer call site using this helper to allocate from component counts, so we retained the arithmetic. This is a documentation ambiguity with a possible allocation consequence, not an observed GPU overwrite.

**Alignment domain.** The direct length functions accept integers from zero through 4,294,967,295 in these proofs. The vector calculation covers counts through 4,000,000 and lengths through 1,024. These conservative bounds let the checker discharge both helper preconditions and prove that every intermediate is a safe integer. RattleScript verifies minimal four-unit stride padding and sixteen-unit total padding. This does not certify a complete GPU layout standard or the size limits of a particular device.

**Interleaved storage.** The original checked layout was a stable 12-cell Float64Array with stride six, offset one and four components per vertex, with normalization disabled. Index one selects the second vertex. Generic component access selects component two. Every contract checks the return value and all twelve cells, including padding on each side. Dropping or shifting the offset in checker fixtures failed the contract.

**Update ranges.** A structural rule checks the exact array operation. The symbolic proof checks the stored start and count. Existing entries survive a push, and clearing sets the same list's length to zero. This assumes a writable ordinary dense array and room to append. A fixture swapping the two parameters failed. The checked Three.js methods passed. Validation of user-supplied offsets and counts, texture row packing and actual GPU transfers remain open.

## Exceptional renderer cleanup

At a0914b2 the `DirectRenderPipeline.render` runtime test calls the fork method with a renderer double. It borrows the context node, calls render and restores the original node exactly once on success and on a thrown error. Tone mapping, color space and dithering are restored in both cases. No GPU is used. This does not exercise XR, background changes, callbacks, context replacement by another writer or failures in the property setters.

The separate `verifyCleanup` API in `@rattlescript/core` checks a synchronous JavaScript body such as `acquire(); try { if (early) return; use(); } finally { release(); }`. It explores both outcomes of each identifier guard, treats acquisition and release as total, and permits each use to throw a fresh exception. Every exit must release exactly once. A catch can rethrow its `error` binding. The default contract propagates the first use failure, including through nested finalizers. Set `propagate: false` for handled failures. Only one resource is modeled. Unsupported operations and path exhaustion fail closed. This adapted proof and runtime test add zero direct proofs and found no new fork bug.

## Reproduce the checks

From the RattleScript repository root, use the pinned submodule and run the source checker.

```sh
git-dedup submodule update --init --depth 1 submodules/three.js
pnpm install --frozen-lockfile
pnpm build
pnpm check:three
pnpm rts check --isolated --float64 submodules/three.js/src/math/Triangle.js
```

To reproduce the centroid failure at 0152311, copy the math source directory to a temporary directory. In the copy, replace the precondition on `Triangle.getMidpoint` with the following line and check the copied file with the same flags.

```js
 * @requires target === this.c && this.a.x === 1 && this.b.x === 2 && this.c.x === 0
```

For the smootherstep witness at 0152311, add `@requires x === 0.999999 && min === 0 && max === 1` and `@ensures result <= 1` to that function in a temporary copy of MathUtils.js. Both experiments deliberately ask for a property that fails on the indicated revision.

## Runtime counterexamples from the numeric migration

The [regression script](scripts/check-three-regressions.ts) reproduces both problems on the pinned fork with ordinary JavaScript. These checks characterize the current behavior. A fix will need to change the implementation and update the expected results.

### A vector can be perpendicular to itself

For either `Vector2` or `Vector3`, construct `v = new Vector3(x)` or its two-dimensional equivalent with `x = 2 ** -300` or `x = 2 ** 300`. Each vector has exact, nonzero length `x`. In all four cases `v.angleTo(v)` returns `Math.PI / 2` instead of zero. The product of squared lengths underflows to zero or overflows to infinity before the square root. Both implementations need a calculation that avoids this intermediate product at extreme scales.

### Power-of-two rounding can cross the input

Let `p = 2 ** 49`. Both adjacent integers are exactly representable. On the tested Node runtime `Math.log2` rounds to 49 for both inputs, so applying floor or ceiling to the logarithm loses the distinction.

| Call                     |  Expected |  Observed |
| ------------------------ | --------: | --------: |
| `floorPowerOfTwo(p - 1)` | `2 ** 48` | `2 ** 49` |
| `ceilPowerOfTwo(p + 1)`  | `2 ** 50` | `2 ** 49` |

The lower bound exceeds its input and the upper bound falls below its input. A check against the original value can detect when a rounded candidate is on the wrong side.

## Ray.intersectsPlane misses a forward hit

The [pinned method](https://github.com/bhouston/three.js/blob/c414b7cb8698d66576414297b0922c72cc462346/src/math/Ray.js) compares the product of the slope and the distance to zero. A ray from `(1e-300, 0, 0)` with direction `(-1e-300, 1, 0)` meets the plane x = 0 at parameter 1. The direction has binary64 length 1. The product rounds to negative zero, so `intersectsPlane` says false. On the same inputs `distanceToPlane` returns 1 and `intersectPlane` returns `(0, 1, 0)`.

The arithmetic contract passes. A fixed-input guarantee requiring a hit fails on the original method body. [The regression check](scripts/check-three-regressions.ts) runs both the independent solver query and the three Node calls. Comparing the two signs directly would avoid this underflow. The fork still contains the bug.

## Open midpoint failures in MathUtils

The endpoint repairs leave four interior cases open. We checked the functions from [the annotated fork at 5fbb93e](https://github.com/bhouston/three.js/blob/5fbb93e4050c13fc874f58dea9d743870955c57e/src/math/MathUtils.js) in isolated float64 mode. Direct calls in Node reproduced the same results at that revision and at [ff0605d](https://github.com/bhouston/three.js/blob/ff0605da02af57a01fc83eaff344f43d4eef6f9c/src/math/MathUtils.js).

| Call                                   | Expected |  Observed |
| -------------------------------------- | -------: | --------: |
| `mapLinear(5e199, 0, 1e200, 0, 1e200)` |    5e199 | +Infinity |
| `inverseLerp(-1e308, 1e308, 0)`        |      0.5 |         0 |
| `smoothstep(0, -1e308, 1e308)`         |      0.5 |         0 |
| `smootherstep(0, -1e308, 1e308)`       |      0.5 |         0 |

The first call maps an interval onto itself. Multiplication overflows before division can recover the finite answer. In the other three calls the span overflows to positive infinity. The numerator stays finite, so the normalized coordinate becomes zero. Both smoothing polynomials should evaluate to one half at the center. Clamping their output cannot recover the lost input.

To reproduce the proof, copy the documented function into a temporary JS file and replace its contract tags while keeping the parameter annotations. For `smoothstep` and `smootherstep`, use

```js
/**
 * @param {number} x
 * @param {number} min
 * @param {number} max
 * @requires x === 0 && min === -1e308 && max === 1e308
 * @ensures midpoint: implies(x === 0, Object.is(result, 0.5))
 */
```

Run `pnpm rts check --isolated --float64 --json` with the file path. The failed clause is `midpoint`. For the other rows, bind each parameter to the corresponding table argument and check the expected result with `Object.is`. These checks ask for an independent mathematical value. Restating the implemented formula as a contract permits all four errors.

A possible repair is to normalize before multiplying and rescale the inputs when the span overflows. Check subnormal spans, signed zeros and endpoint behavior separately before changing the implementation.

### Adversarial replay at a0914b2

Run `pnpm rts explore-numerics packages/three/scripts/three-numerics.mjs --seed 114 --budget 128 --gen-tests repro.mjs`, then `node --test repro.mjs`. Both commands intentionally fail on the pinned revision. The four MathUtils probes reuse the source bodies with fixed-input midpoint contracts. Bounded Node comparisons exercise those four methods, degenerate Box2 and Box3 centers, and a Vector3 interpolation endpoint. These probes add zero direct proofs.

Shrinking exposed underflow in addition to the known overflow. With `u = Number.MIN_VALUE`, `mapLinear(u, 0, 2*u, 0, 2*u)` returns zero on the fork. The identity map should return `u`. Its intermediate product rounds to zero. This is a runtime finding.

The command executes trusted fixture code. Export a `properties` array with unique names and synchronous `accepts(x)` and `holds(x)` predicates. Each scalar can generate correlated inputs. Only properties setting `nonfinite: true` receive NaN and infinities. Optional `symbolic: { source, parameter }` supplies one isolated JavaScript contract and its scalar witness parameter. Only concrete runtime failures produce tests. The budget counts proposed inputs per property, including skips. Shrinking tries smaller boundary values then up to 64 halvings and reports its separate cost. Each test preserves one failing value per property, which may expose a different cause than the original witness.

## Sequence contracts and stronger checks on the fork

The [sequence patch](https://github.com/bhouston/three.js/pull/381) changes annotations only. `BufferAttribute`, `InterleavedBuffer` and `Texture` now specify the entire appended record with `appended(this.updateRanges, {start, count})`. A valid push preserves the identity and order of the previous entries. The checker rejects an unmodeled write through an alias. [Sequence tests](../../tests/sequence.test.ts) also exercise a two-push variant derived from the fork. The [bounded queue](../../examples/isolated/queue.js) is a separate model. Three.js exposes its arrays publicly, so the queue's exclusive ownership assumption would need additional justification there.

| Feature                                                 | What was checked                                                                                                                                                            | Scope                                                                                                                                                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Immutable records](../../tests/record-results.test.ts) | Emitted width and height matched `Box2.getSize` for 2,401 combinations. Replacing height with width failed the height clause.                                               | Differential comparison with a record projection of a mutable target.                                                                                                                                 |
| [Proof imports](tests/three-proof-imports.test.ts)      | The extracted `MathUtils.clamp` body verified against an imported predicate and lemma. All 512 runtime triples agreed. A false lemma blocked emission.                      | Runtime inputs include values outside the proof domain. The native signature and proof modules are test fixtures.                                                                                     |
| [Generic callbacks](tests/three-growing-step.test.ts)   | A consumer processed real `BufferAttribute.addUpdateRange` records. A step of `count² + 1` guarantees growth. Omitting the increment failed for zero count.                 | The consumer converts counts to bigint. This checks a client of the fork, not a callback implementation in Three.js.                                                                                  |
| [Proof evidence](scripts/audit-three.ts)                | With finite endpoints and a non-NaN product, `damp` passes `t <= 1` to `lerp`. The only external assumption needed in a completed minimization was the `Math.exp` contract. | A temporary JSDoc change asks for that bound without restricting other uses of `lerp`. It establishes neither a lower bound nor a finite result. A timeout can leave the support marked conservative. |

## Binary64 interval checks (#113)

Run `pnpm exec tsx packages/three/scripts/audit-bounds.ts` to compare ten matched arithmetic checks and exercise the pinned fork at a0914b2. The script reproduces both point-box failures below on Box2 and Box3. Both preserve the least positive and negative subnormal in the same test. The adapted correction computes the sum first and halves each operand separately only if the sum is nonfinite. The interval checker proves the corrected center equals the sole coordinate at all four inputs. Always halving first would round the least subnormal to zero.

Two more adapted checks use Vector3 arithmetic. For x in [3, 3.000000000000001], y = 4 and z = 0, the length after normalization differs from 1 by at most 2⁻⁴⁰. For x in [1, 2], y in [2, 3] and z = 0, squared distance from the origin stays in [0, 16], sufficient for containment by a radius-4 sphere. The script also calls the fork at sample points. These are expression proofs and runtime tests, with no change to direct method coverage.

| Local run with Node 26   | Elapsed | Proved | Refuted | Inconclusive |
| ------------------------ | ------: | -----: | ------: | -----------: |
| Interval API             |  5.3 ms |      8 |       2 |            0 |
| Isolated binary64 solver |  27.1 s |      6 |       2 |            2 |

Both checks refuted the original extreme-coordinate cases. This one run measures the ten API checks, including parsing and solver initialization. File generation and fork runtime calls are outside the timers. The solver verifies complete JSDoc fixtures and checks call obligations. The interval API checks expressions directly. Timing and timeouts depend on machine load.

## Open box failures

Run `pnpm exec tsx packages/three/scripts/audit-three.ts` from the RattleScript root. The audit verifies a record-valued reference calculation for the three specific segments below, then compares its emitted JavaScript with calls to the actual fork. It prints discrepancies so that fixes can be retested without requiring a known bug to persist. These are runtime reproductions with a bounded reference proof. The general Three.js methods have no such proof.

### A shared center halves the bounding sphere radius

Construct `box = new Box3(new Vector3(), new Vector3(4, 0, 0))`. Passing a fresh sphere to [getBoundingSphere](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/Box3.js#L698) gives center (2, 0, 0) and radius 2. Pass `new Sphere(box.min)` or `new Sphere(box.max)` instead. Both yield radius 1. The result excludes both original endpoints.

The method writes the center into the target before measuring the diagonal. When the center shares an endpoint, the measurement sees a segment of length 2. Computing the radius from the original bounds before writing the center would avoid that dependency.

### A finite point box has an infinite center

Set both x coordinates to `1e308` with all other coordinates zero. Both [Box2.getCenter](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/Box2.js#L189) and [Box3.getCenter](https://github.com/bhouston/three.js/blob/a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7/src/math/Box3.js#L258) return positive infinity on x. Repeating with `-1e308` gives negative infinity. Each box is nonempty and its center should equal its sole point.

The vector sum overflows before multiplication by one half. A repair could halve the operands first when the sum of finite components overflows. Retain the original order for tiny components, since halving a subnormal first can lose it.

## Conditional center writes and defaults (#109)

Run `pnpm exec vitest run tests/js-branches.test.ts` with the pinned submodule initialized. Five wrapper contracts now pass in float64 mode against unmodified fork bodies. These are caller proofs and add no annotations to the fork.

- Four wrappers call `Box2.getCenter` and `Box3.getCenter`, each with an arbitrary target that may alias a bound and with a freshly allocated vector. Under the non-NaN requirements of `isEmpty`, the proofs check target identity or freshness and every coordinate against the entry bounds. Empty boxes yield zero. Otherwise the expected operation is addition followed by multiplication by 0.5, which still permits the overflow above.
- A fifth wrapper checks that `Vector3.clone().set(3, 2)` returns a distinct vector with x set to 3 and the original z. Separate synthetic tests reject a different returned target and a reordered write.

The original `Box3.getBoundingSphere` caller still stops at the assignment to `target.radius`. The shared-center bug above remains a runtime finding. The conditional model requires both arms to return the same object or two scalars. Allocation covers plain numeric constructors and assumes static dispatch, including for `new this.constructor(...)`. Boolean defaults alone do not establish a proof of `Quaternion.setFromEuler`.

## Pairwise alias exploration (#108)

Run `pnpm rts explore-aliases packages/three/scripts/box3-aliases.mjs --budget 64 --gen-tests box3.test.mjs`, then `node --test box3.test.mjs`. Both commands intentionally exit 1 on the pinned fork at `a0914b2f50fd79b16d3fdd4b7f34ac79e87580b7`. The fresh sphere passes. Sharing the center with either endpoint changes the radius from the expected 2 to 1 on the original segment. The fixture snapshots the midpoint and half-distance before the call. It rejects coincident endpoint identities. Four configurations were considered, one excluded by that precondition, and both failures still reproduce after reducing the segment length to 1 and starting radius to 0. Reading the size before writing the center passes both regressions in the adapted test implementation.

This runtime experiment independently reproduces the existing Box3 finding. It adds no formally verified declarations or new bugs.
