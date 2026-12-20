# Three.js math verification with ProofScript

We started with [Three.js 3927a1f](https://github.com/mrdoob/three.js/tree/3927a1ffcee160651548290b611850d55962bc1b). The changes below live on [the annotated fork](https://github.com/bhouston/three.js/tree/proofscript-math). Separate patches are identified explicitly. This report makes no claim about acceptance upstream.

## What the checker established

| Three.js revision                                                                             | Verified declarations | Scope added                                                                                  |
| --------------------------------------------------------------------------------------------- | --------------------: | -------------------------------------------------------------------------------------------- |
| [8e56c33](https://github.com/bhouston/three.js/tree/8e56c33e070547a70dd3a4feb590bca418d6c580) |             134 / 556 | Scalar functions, class methods, mutation, aliasing and calls                                |
| [0152311](https://github.com/bhouston/three.js/tree/0152311c8cbd063ed33b6bbdc0b3e3df6d5bbbfc) |             252 / 556 | Matrix storage, geometry, vector transformations, rounding, scalar helpers and interpolation |

A passing declaration satisfies its written postconditions for inputs meeting its preconditions under the model below. Some contracts verify a formula component by component. Stronger checks ask independent questions, such as whether interpolation returns its endpoint, whether a result lies in range or whether a method still works when an input doubles as the output. Proving the formula alone can miss all three.

## Fixes in the annotated fork

### A destination overwrote a live input

| Methods                     | What went wrong                                                                                                                                                           | Change and evidence                                                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Line3.at`                  | For endpoints (1, 2, 3) and (5, 6, 7), writing the midpoint into the start returned (4, 4, 4) instead of (3, 4, 5). The last addition read the scaled delta as the start. | [Use lerpVectors](https://github.com/bhouston/three.js/commit/d197f0129755e55b4b0407ee66fca1d171d47634). Originally observed at runtime. With the coordinates supplied, ProofScript selected the start as the failing target. The corrected component contracts pass. |
| `Ray.at`                    | Copying the origin into the direction destroyed the direction before scaling it.                                                                                          | Evaluate all three arguments to `target.set` before writing. Same discovery sequence as the line case. The solver selected the direction.                                                                                                                             |
| `Line3.closestPointToPoint` | The final interpolation repeated the destructive delta calculation when the target was the start.                                                                         | Delegate to the corrected `at`. Earlier runtime evidence covers this path. The full projection remains outside the proof.                                                                                                                                             |
| `Ray.closestPointToPoint`   | The target held an intermediate displacement, so reusing the origin or direction could change the projection and final addition.                                          | Compute the projection using a scratch vector and call `at` on the forward path. The complete branch logic remains unverified.                                                                                                                                        |
| `Line3.set`, `Line3.copy`   | `line.set(line.end, line.start)` collapsed a segment to a point. A source line whose end is the destination start has the same problem.                                   | [Save the second vector's coordinates](https://github.com/bhouston/three.js/commit/8e56c33e070547a70dd3a4feb590bca418d6c580) before writing the first. Delegate copy to set. ProofScript exposed the overlap and verified the fix.                                    |
| `Ray.set`, `Ray.copy`       | Writing the origin first destroyed an input direction shared with that origin.                                                                                            | Snapshot direction coordinates, then write the two vectors. Copy delegates to set. ProofScript checked the same entry-value guarantees across calls.                                                                                                                  |

For the setters, the receiver must have two distinct destination vectors. A single object cannot simultaneously store two different values. Arguments may refer to either destination. The key contract is `Object.is(this.end.x, old(end.x))`. Without `old`, the comparison can read the same overwritten coordinate twice. For numbers, `Object.is` accepts a copied NaN and detects a change between positive and negative zero. Object identity uses `===`.

### Floating-point interpolation lost exact endpoints

[The endpoint patch](https://github.com/bhouston/three.js/commit/265c8e640ca0cc7d49a8105fe31ac0fe31cb8d6e) selects the endpoint before evaluating arithmetic that could overflow or round away the answer.

| Methods                                                                                                    | Failure                                                                                                                                                                                      | Fix                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Vector2`, `Vector3`, `Vector4` methods `lerp` and `lerpVectors`, plus `Color.lerp` and `Color.lerpColors` | For a component going from 1e16 to 1 at weight 1, subtraction rounds to −1e16 and the sum becomes 0. Opposite extreme finite inputs can overflow the difference and produce NaN at weight 0. | Return the chosen component directly at 0 and 1. Preserve the original evaluation order elsewhere. ProofScript confirmed the supplied cancellation example and checked the new branches. |
| `MathUtils.mapLinear`                                                                                      | Mapping 1 from [0, 1] to [1e16, 1] loses the final 1. A large intermediate product can also overflow before division.                                                                        | Return the matching output endpoint directly. The contract requires an increasing input interval.                                                                                        |
| `MathUtils.inverseLerp`                                                                                    | For opposite finite extremes, both differences at the upper endpoint can overflow. Infinity divided by infinity gives NaN.                                                                   | Handle equal bounds and the first endpoint as 0, then the second endpoint as 1.                                                                                                          |

The separate scalar `MathUtils.lerp` uses weighted terms and has a finite-input endpoint proof with `===`. That proof does not require signed-zero preservation. No general interpolation error bound has been established.

## Additional counterexamples at 0152311

We checked temporary copies of the sources with the relevant alias restriction replaced by the listed input and with entry values in the expected result. The checker read JavaScript source without executing Three.js. A precondition that excludes an overlap limits a proof. It does not repair that overlap.

| Affected methods                             | Counterexample and cause                                                                                                                                                | Status at this revision                                                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Triangle.getMidpoint`                       | Set the x coordinates of a, b, c to 1, 2, 0 and write to c. The partial sum overwrites c with 3. Adding c again gives 6 and the returned coordinate is 2 instead of 1.  | ProofScript confirmed the failure. The contract excludes c. A separate patch saves the partial sum.                                                                            |
| `Triangle.set`, `Triangle.copy`              | When the second input is the first destination, writing 0 into the first vector destroys the second input's 1. The third input can also overlap an earlier destination. | Proven with restrictions on later inputs. Snapshot later coordinates before the first copy to lift the restrictions.                                                           |
| `Box2.set`, `Box3.set`, both `copy` methods  | The incoming maximum is the destination minimum. Copying a minimum of 0 destroys the previous maximum of 1.                                                             | Restricted. Save the incoming maximum first.                                                                                                                                   |
| `Box2.translate`, `Box3.translate`           | Translate [1, 3] by its minimum. The offset becomes 2 before the upper addition, giving 5 instead of 4.                                                                 | Restricted. Read the offset once.                                                                                                                                              |
| `Box2.expandByVector`, `Box3.expandByVector` | Expand [1, 3] using its minimum. Subtraction changes the expansion to 0, leaving the maximum at 3 instead of 4.                                                         | Restricted. Save the expansion before subtracting.                                                                                                                             |
| `Box2.union`, `Box3.union`                   | The receiver has inverted bounds [1, 0] and the other box is [0, 1]. Its maximum shares the receiver minimum. The first write changes 1 to 0, losing the upper bound.   | Restricted. This witness uses an empty receiver. Read the second maximum before updating the minimum.                                                                          |
| `Plane.setFromNormalAndCoplanarPoint`        | Pass the old normal (0, 1, 0) as the point and (1, 0, 0) as the new normal. Copying first makes the constant −1 instead of zero.                                        | Restricted. Compute the dot product before copying. The comparison must refer to the original point.                                                                           |
| `Line3.applyMatrix4`                         | Both endpoints refer to the same vector at x = 1. Translating by +1 transforms it twice, yielding 3 instead of 2.                                                       | Restricted to distinct endpoints. Transform a shared vector once.                                                                                                              |
| `MathUtils.smootherstep`                     | With x = 0.999999, min = 0, max = 1, ProofScript refuted `result <= 1` and returned 1.0000000000000018.                                                                 | Open. Current contracts prove endpoint behavior and the rounded polynomial. A range guarantee would require a change such as clamping, with a decision about NaN and overflow. |

## Related fixes on separate Three.js branches

The following changes were located in parallel Three.js work. They have earlier runtime evidence or code-review evidence. They are excluded from the count of defects discovered by ProofScript unless a formal counterexample is described above.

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
- The numeric work models binary64 arithmetic, signed zero, NaN, infinities, integer rounding and numeric fallback. Square root is assumed correctly rounded. Sine, cosine and atan2 are deterministic abstract functions with library constraints. Matching expressions do not establish trigonometric accuracy, real-number identities or exact unit length.
- The geometry, vector and matrix work checks component equations, bounds, copies, transforms, transposes, products and caller-visible effects. An inconclusive solver result is neither a proof nor a counterexample. The checker counts declarations with all stated obligations discharged. It counts top-level function declarations and methods of top-level classes including static methods, excluding constructors, accessors and nested functions.

## Reproduce the checks

From the ProofScript repository root, use the pinned submodule and run the source checker.

```sh
git-dedup submodule update --init --depth 1 submodules/three.js
pnpm install --frozen-lockfile
pnpm check:three
pnpm check --isolated --float64 submodules/three.js/src/math/Triangle.js
```

To reproduce the centroid failure at 0152311, copy the math source directory to a temporary directory. In the copy, replace the precondition on `Triangle.getMidpoint` with the following line and check the copied file with the same flags.

```js
 * @requires target === this.c && this.a.x === 1 && this.b.x === 2 && this.c.x === 0
```

For the smootherstep witness, add `@requires x === 0.999999 && min === 0 && max === 1` and `@ensures result <= 1` to that function in a temporary copy of MathUtils.js. Both experiments deliberately ask for a property that fails on the indicated revision.
