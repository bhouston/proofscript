# Objects in the intermediate representation

This is the design for [#422](https://github.com/bhouston/rattlescript/issues/422), with a prototype that implements part of it. Nothing that users run depends on the prototype. The choices are listed [at the end](#decisions).

**In short:** lower methods from the syntax tree to an IR with object references, field reads and field writes. Let `Execution` in the engine keep one map per field name, as it already keeps locals, and give each entry value a scalar symbol. Do not use SMT arrays for fields.

## Problem

`mutation.ts` executes a method symbolically to print JavaScript text, and the engine then executes that text again. Both are part of the trusted base. The first needs its own alias model, branch merging and inlining, and each specialised rewriter accepts its own subset of JavaScript. The engine already does all of these for functions, except objects.

## Additions to the IR

These are in [ir.ts](../../packages/core/src/ir.ts). Only the prototype produces them.

```ts
type Sort = … | 'object'; // a reference or null

type Expr = …
  | { kind: 'null' }
  | { kind: 'field'; object: Expr; field: string; entry?: boolean }; // entry: inside old(...)

type Stmt = …
  | { kind: 'write'; object: Expr; field: string; value: Expr };

interface HeapField {
  name: string;
  sort: Sort;
  refinement?: string; // such as uint8
  nullable?: boolean;
}

interface Fn {
  …
  heap?: HeapField[]; // the fields in use, shared by a method and its callees
  expanded?: boolean; // only a callee: run its body at each call, with no proof of its own
}
```

A method is an `Fn` whose first parameter is `this`. A call of a method is an ordinary `call` with the receiver as the first argument. `===` and `!==` compare references through the existing `binary` kind.

These are needed later and are not in the prototype:

```ts
type Expr = …
  | { kind: 'new'; name: string; args: Expr[] }; // name is the Fn of the constructor

interface Fn {
  …
  invariants?: { class: string; expr: Expr }[]; // over a variable named this
  preserves?: { object: Expr; field: string }[]; // slots that no write may reach
}
```

## Semantics

**Identity.** An object is a value of an uninterpreted Z3 sort, and `null` is one such value. Two references are the same object exactly when their terms are equal. Nothing is assumed distinct, so every alias between parameters, the receiver and the objects in their fields is possible by default. Equality is transitive in the solver, so no constraints for that are generated.

**Fields.** The state has one map per field name, from object to value. A field name has one sort and one declared type in the whole method, whichever class it belongs to. Two references of different declared classes can therefore alias, which allows for subclasses and duck typing and can only make a proof harder.

**Reads.** `x.f` reads the current map of `f` at the object `x`. Reading `x.f.g` reads the map of `g` at the object that `x.f` holds now. If `x.f` and `a` are the same object, then `x.f.g` and `a.g` are the same value. This is what [#410](https://github.com/bhouston/rattlescript/issues/410) needs, and it holds without comparing paths.

**Writes.** `x.f = v` makes a new map that answers `v` for `x` and asks the previous map for any other object. JavaScript evaluates the object before the value, and so does the lowering. If the value contains a call, the write applies to the state after the call. A write to a refined type such as `uint8` first asserts its domain.

**Branches.** Each arm starts from the same maps. After the `if`, a map reads both arms and selects. A `return` keeps the state of its own path, and each postcondition is checked once per return.

**Distinct references.** If `a !== b` holds on a path, a read there skips writes that go through the other reference. This comes from `@requires`, `if`, `?:`, `&&` and `||`. It is only a simplification, but the solver needs it: see [the measurements](#measurements).

**`old`.** `old(e)` evaluates `e` with every field read from the entry maps. Parameters cannot be reassigned, so they need no old value. `old(this.f).g` is the current `g` of the object that `f` held at entry, and `old(this.f.g)` is its `g` at entry. A `@snapshot` is a constant at the start of the body.

**Entry facts.** For each entry value that is read, the engine assumes what the declared type says: a non-nullable reference is not `null`, and a refined number is in its domain. It assumes this only for entry values, never for values the method wrote.

**Null.** Reading or writing a field of a reference that can be `null` is a proof obligation at that access. If no field in use is nullable there is nothing to prove.

**Fresh objects** (not in the prototype). `new C(…)` makes a constant that differs from `null`, from every parameter and from every reference read from an entry map, before or after the allocation, and from every other fresh object. The engine keeps the list, so most of these comparisons never reach the solver. The constructor then runs as an expanded callee with the fresh object as `this`. A field that the constructor leaves out must be rejected, not read from the entry map, because entry facts do not hold for a fresh object.

## How the frontend finds methods and types

[Methods](../../packages/core/src/methods.ts) stays the only source for classes, fields, accessors, overrides and call targets. It already refuses what would make a field or a call unpredictable. The prototype uses it as it is. The TypeScript checker cannot replace it yet: the annotated Three.js files do not type-check, and names such as `float64` do not resolve in them.

The prototype has its own small lowering in [method-lowering.ts](../../packages/core/src/method-lowering.ts), about 450 lines, over the shared arithmetic in `scalar.ts`. The end state is `lowerBody` in `frontend.ts`, with the `lower-*` modules it calls and a scope that knows `this`. Then loops, arrays, strings and `Math` work in methods because they work in functions. A second full lowering must not remain.

Contracts are parsed at their own offset in the file, so each clause has its true position without a position map.

## Calls, invariants and permissions

**Calls** run the callee's body in the caller's state, as today. Its `@requires` is an obligation at the call, and its `@ensures` is not used. A summary would need a statement of what the callee leaves alone, and `@writes` does not say that for objects other than the ones it names.

The engine enforces this, whatever a frontend produces:

- A call of an `expanded` function always runs its body, even if it has postconditions. They are then obligations at the call, never assumptions.
- A call of a function that has a heap and is not expanded is rejected.
- An expanded function has no proof of its own and is not reported as verified. The other members of its call group are still checked. An expanded callback still owes its growth obligation.
- Recursion through an expanded function is rejected. Without `decreases` it is rejected before anything runs. With `decreases` the second call is rejected, because only a summary could stand for it.
- In a postcondition, each return has its own fields and locals, and a local never replaces a parameter or the result.

An operand of `?:`, `&&` or `||` that calls a writing method needs a state of its own, merged like an `if`. The prototype rejects it. This is the largest group of unsupported methods in the Three.js files, and it belongs in the engine, where functions with local mutation can use it too.

**Invariants.** Assume the invariant of a class the first time an entry object of that class is read, and check it at the end of the constructor, before a call on the object and at each return, for every object whose invariant reads a field that the method wrote through any alias. The aliases come from the same maps, so this needs no extra model.

**Permissions.** `@reads` and `@writes` restrict paths in the source text, so the frontend checks them while it lowers, with no solver. `@preserves` is about identity: each `write` to the field gets the obligation that its object is not a preserved one, evaluated at entry.

## Counterexamples

Objects have no printable value. The engine names each entry object by the first path that reached it, such as `this`, `a` or `third.f`, and each scalar as that name and the field: `third.f.v = 3`. Aliases print as `alias.this.a = true`. The names come from IR nodes, so there is no `$` to decode and nothing for a user's own `$` to collide with. `Execution.build` makes the objects and hands them over in `Problem.heap`, and `answer.ts` adds them to the values it shows.

The prototype prints an alias only if it is true. The current path prints every pair, true or false.

## Unsupported

The current limits stay: Proxies, dynamic property names, `delete`, `defineProperty`, prototypes changed after the class, accessors with effects, recursion without a measure, and calls whose target can be replaced.

The prototype also rejects these, which the current path supports in some form: class invariants, permissions, `new`, accessors, strings, nullable parameters and results, calls in a conditional operand, `switch`, chained assignment, module-level scratch objects, optional parameters, trigonometry, rounding, and helpers such as `clamp`. It rejects every loop. One field name with two declared types in one method is rejected too.

Array elements are fields named by a literal index, which needs a length in `@requires`, as today. A symbolic index needs a map from object and index, which is work for [#424](https://github.com/bhouston/rattlescript/issues/424).

## Soundness assumptions

The first three are the same as for the current path.

- Declared types hold for arguments and for every object reachable from them at entry. Callers outside the checked code must respect them.
- Fields are ordinary data properties, and `Methods` finds the only possible target of each call.
- No other code runs during the method.
- Entry maps are total functions. A fact about an entry value can therefore be assumed on every path. This is true only while no fresh object can reach an entry map.
- A value read with the knowledge that two references differ is used only where they do. `Heap.within` is the single place that enters such a scope, and a mistake there could produce a false proof.
- Maps are cached by the number of a Z3 term. Z3 reuses the number of a term that nobody holds, so the heap keeps every such term.

The tests compare 40 random programs with execution on every heap of four objects, and a program must verify exactly when it holds. They include nested references, branches, early returns and preconditions. A longer run with 700 programs found no difference.

## Measurements

The unit is Z3's resource count, which does not depend on the load of the machine unless a query times out. Each method has its own process and only its own contract. The Three.js files are those of the submodule.

The prototype has only the scalar encoding. The code for all the encodings, and the scripts that produced these numbers, are in commit [3c711fc](https://github.com/bhouston/rattlescript/tree/3c711fc26bd3f8090b4392f5bd73f081dcecf9c8/studies/object-ir). [sweep.ts](../../studies/object-ir/sweep.ts) compares the current path with the prototype on one file.

- **Current** is `mutation.ts`: scalars with one Boolean per pair of objects.
- **Scalars** gives each entry value a symbol. If two objects are equal, their values are equal. The engine resolves reads over writes.
- **Arrays** has one SMT array per field and leaves reads over writes to Z3.
- **Selects** is a diagnostic: entry values come from an array, but the engine resolves reads over writes.

| Method               |    Current |    Scalars |      Selects |                Arrays |
| -------------------- | ---------: | ---------: | -----------: | --------------------: |
| Vector3.add          |      1,835 |         10 |           10 |                    10 |
| Vector3.crossVectors |      2,978 |         10 |           10 |                    10 |
| Vector3.applyMatrix4 |     11,531 |      1,090 |        7,427 |                 7,427 |
| Sphere.applyMatrix4  |     31,732 |      2,935 |        9,926 |                 9,942 |
| Line3.applyMatrix4   |     20,522 |      1,215 |        8,543 | not verified (memory) |
| Box3.translate       |      2,959 |        759 |        3,764 |               114,352 |
| Box3.union           |      4,305 |        858 |        4,762 |             1,641,008 |
| Triangle.getMidpoint |      4,351 |         14 |           14 |            34,900,303 |
| Box3.isEmpty         |  1,642,886 |  1,282,967 |    1,648,117 |             1,648,117 |
| Box3.expandByPoint   |  2,211,032 |  1,988,872 |    1,923,571 |             2,516,528 |
| Box3.intersectsBox   |  6,821,174 |  5,571,622 |    6,430,132 |             6,430,132 |
| **Wrong versions**   |            |            |              |                       |
| Box3.union           |     14,633 |      9,538 |       10,828 |                66,738 |
| Box3.translate       | 11,067,120 | 11,704,951 |    9,193,544 |            12,777,808 |
| Vector3.crossVectors | 12,027,474 | 12,384,035 | inconclusive |          inconclusive |

The same comparison on all contract methods of 18 files in `src/math`, with one process per file. The current path verifies all of them. The prototype supports 217 of the 346 methods, and the totals are for those 217.

|                                     |    Current |    Scalars |    Selects |     Arrays |
| ----------------------------------- | ---------: | ---------: | ---------: | ---------: |
| Verified                            |        217 |        217 |        217 |        216 |
| Resources                           | 17,852,078 | 14,189,237 | 15,308,211 | 79,873,271 |
| Resources without the 7 most costly |    736,555 |    112,025 |    340,507 | 64,728,692 |

**Scalars cost no more than today in nearly every method.** On small methods most of the gain is one query. The current path asks whether its alias constraints can be satisfied, and the prototype has no such constraints. The goals themselves cost 2 units on both paths. On methods with costly goals the gain is small, because the solver does the same floating-point work.

**Arrays are much worse when two writes can alias.** With scalars, the engine resolves a read before Z3 sees it. If the references are known to differ, the two sides of `Object.is` become the same term and the goal is trivial. With arrays, Z3 gets two different terms over a chain of stores and starts to convert the floating-point arithmetic to bits before it settles the aliases. `Selects` shows that this is the cause: with the same arrays at entry and the engine resolving the writes, the cost is close to scalars. Methods that write through one object are not affected.

**These shapes get worse with scalars:**

- An early return with a long contract. Each clause is checked once per return instead of once on the merged state, so `Matrix4.invert` goes from 4,637 to 15,097 and `Matrix3.invert` from 2,614 to 3,594. Both remain cheap.
- Wrong versions of aliased methods with multiplication, by 3% to 6%. They are the slowest cases on both paths, at about 12 million units.
- `Box3.expandByPoint` varies in both directions. In its own process it is 10% cheaper, and after other methods in one process it is 13% dearer.

**The pruning of distinct references is necessary.** Without it for `if (this.end !== this.start)`, `Line3.applyMatrix4` runs out of memory with scalars too.

**What this does not show.** The 129 unsupported methods include those with scratch objects, trigonometry and conditional calls. Their cost is unknown. The files outside `src/math` were not measured, and neither were invariants, fresh objects or methods with many nullable references. #425 should repeat the comparison for each feature it adds.

## Migration

1. **This design**, with the decisions below.
2. **[#423](https://github.com/bhouston/rattlescript/issues/423), bitwise.** Add the 32-bit operators to the engine for functions first. That part does not depend on objects. Then route the methods that `bitwise.ts` accepts through the lowering here, which only needs reads, writes and `@requires`. The three variations in #422 also need locals, which the prototype has, and invariants, so invariants come in this step.
3. **[#424](https://github.com/bhouston/rattlescript/issues/424), data layouts.** Needs loops over objects (a loop forgets the maps it writes) and array elements with a symbolic index. Do `uintRange` and the reductions before anything that stores.
4. **[#425](https://github.com/bhouston/rattlescript/issues/425), `mutation.ts`.** In order: chained assignment, `switch` and conditional calls, which cover most of what the prototype rejects; then fresh objects, scratch objects, accessors, permissions, strings and nullable parameters.

While both paths exist, a method goes to the new one only if every construct in it is supported, and a test runs both on the Three.js files and compares verdicts. The prototype already has that shape: it either lowers a method completely or throws `Unsupported`.

## Decisions

| Subject                                | Decision                                                                                                                               |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Encoding of fields                     | **Scalars**, not SMT arrays. Arrays verify less and cost more, see [the measurements](#measurements)                                   |
| References of unrelated classes        | **May alias**, as in the current path. Assuming otherwise needs a closed class hierarchy                                               |
| One field name with two declared types | **Rejected** at first. If real code needs it, use the weaker type and assume the stronger one per read                                 |
| Calls                                  | **Expand bodies**, as in the current path. Contracts need a new clause for what a method leaves alone                                  |
| Where methods are lowered              | **`lowerBody`**. The prototype stays only until that works                                                                             |
| False aliases in counterexamples       | **Print only the true ones.** It changes output, so it is a separate change after the migration, and the current text stays until then |
| `@snapshot` and `old`                  | **Keep both.** Snapshots also avoid evaluating a long expression once per clause                                                       |
