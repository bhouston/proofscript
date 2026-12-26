# Unsupported features

RattleScript leaves the features on this page out on purpose. Checked code that uses one is rejected with a message that names it. Code that is not checked can use them, except that [`eval` and `Function`](#eval-and-function), [`with`](#with), [namespaces](#namespaces), [objects that look like a class](#objects-that-look-like-a-class) and [changes to built-ins](#changing-built-ins-prototypes-and-methods-at-run-time) also affect the code around them. For everything else that is missing, see [Will it work on my code?](supported.md)

| Feature                                                                    | What to write                                      |
| -------------------------------------------------------------------------- | -------------------------------------------------- |
| [Arrays with holes](#arrays-with-holes)                                    | An array with a value for every element            |
| [`==` and `!=` between different types](#-and--between-different-types)    | A conversion, and then `===`                       |
| [`arguments`](#arguments)                                                  | Named parameters                                   |
| [`eval` and `Function`](#eval-and-function)                                | A function                                         |
| [`with`](#with)                                                            | The object before each field                       |
| [Enums](#enums)                                                            | A union of the values, and a constant for each one |
| [Namespaces](#namespaces)                                                  | Declarations at the top level of a file            |
| [Parameter properties](#parameter-properties)                              | A field, and an assignment in the constructor      |
| [Objects that look like a class](#objects-that-look-like-a-class)          | `new`, or an interface                             |
| [Run-time changes](#changing-built-ins-prototypes-and-methods-at-run-time) | A function or a subclass with its own name         |

TypeScript's [`erasableSyntaxOnly`](https://www.typescriptlang.org/tsconfig/#erasableSyntaxOnly) option reports enums, namespaces and parameter properties in your editor. It allows the forms that produce no code: `declare enum`, `declare namespace` and a namespace that contains only types. It does report `const enum`. RattleScript itself does not read this option.

## Arrays with holes

A hole is a position of an array that has no element. `[1, , 3]` has one, and `new Array(3)` has three.

A hole does not behave like any value. Reading it gives `undefined` and `length` counts it, but `map`, `forEach` and `every` skip it, and `find` does not:

```js
const xs = [1, , 3];
xs.length; // 3
xs[1]; // undefined
xs.every((x) => x !== undefined); // true
```

Every proof about an array would have to say which elements exist. RattleScript assumes instead that they all do, also in the arrays that [callers pass](supported.md#values-that-can-be-null-or-undefined).

Write a value for every element, such as `[1, 0, 3]`. The `Array` constructor is rejected in every form, also as `Array(3)` and `new Array(1, 2)`. Write `[1, 2]`, or start with `[]` and [`push`](rts.md#build-an-array-with-push) the elements.

## `==` and `!=` between different types

If the types differ, `==` converts the values before it compares them. `'' == 0`, `'1' == true` and `1n == 1` are all true.

Few readers know all of these rules. If one side is an object, the conversion can also run code of your program, in its `valueOf` or `toString` method.

Convert one value yourself and use `===`:

```ts
import type { int } from '@rattlescript/core';

/** @ensures result === (text === String(n)) */
export function shows(text: string, n: int): boolean {
  return text === String(n);
}
```

TypeScript reports most of these comparisons too, as error `TS2367`. A value of type `unknown` or `any` needs [a test of its type](supported.md#values-of-any-type) first.

`x == null` and `x != null` are supported, because they only ask whether `x` is `null` or `undefined`. So is `==` between two numbers, two strings, two booleans or two `bigint`s, where it means the same as `===`.

## `arguments`

`arguments` is an object with every value that a call passes, also those without a parameter.

Outside strict mode, it can be another name for the parameters, so that `arguments[0] = 5` also changes the first one. In strict mode, and in a function with a default value, it is not. Its elements have the type `any`, so TypeScript cannot check them. Named parameters say the same with types:

```ts
/** @ensures result >= first && result >= second */
export function larger(first: bigint, second: bigint): bigint {
  return first > second ? first : second;
}
```

For any number of values, take a [readonly array](supported.md#arrays-and-collections).

## `eval` and `Function`

Both run a text as code, as in `eval('x + 1')` and `new Function('return 1')`.

The checker never sees that code. It can give another value to every name that it can reach. `eval` reaches the functions and variables around it. The code of `Function` reaches global names, such as `Math`.

Write the code as a function. In code that is not checked, they also stop checks:

- `eval` rejects every function of the file, and of the files that it is connected to by imports.
- `Function` does the same with `--isolated`, and if one of the files can run as a script, because it has no `import` or `export`. The functions of a script are global names. In other modules, it rejects only class methods in the same file and functions that use a built-in object.

Comparisons such as `f instanceof Function`, and `Function` as a type, are no problem.

## `with`

`with (p) { return x; }` reads `p.x` if `p` has a field `x` when the code runs, and the variable `x` otherwise.

So nobody can say what a name means by reading the code, and an assignment can change either one. JavaScript forbids `with` in strict mode and in modules, and TypeScript reports it in every file. It rejects the whole file, as `eval` does.

Write the object before each field:

```ts
/** @ensures Object.is(result, p.x + p.y) */
export function sum(p: { readonly x: number; readonly y: number }): number {
  return p.x + p.y;
}
```

## Enums

`enum Level { Low, High }` declares a type and an object with its values.

- The type of a numeric enum promises little. TypeScript rejects `const level: Level = 7`, but it accepts every value of type `number`, as in `const level: Level = n`, even if `n` is 7.
- The object is code that TypeScript generates. It is not in your file, so you cannot see what a proof would rely on. For a numeric enum, it also has a field for each number, as in `Level[0]`.

Write a union of the values, and a constant for each one:

```ts
type Level = 0 | 1;
const low = 0;
const high = 1;

/** @ensures result === (level === high ? 20 : 10) */
export function points(level: Level): number {
  return level === high ? 20 : 10;
}
```

The proof knows that a parameter with a [union type](supported.md#literal-types) has one of the listed values.

The declaration of an enum does not affect the rest of a `.ts` file. What counts is what checked code does with it:

- Using a value, such as `Level.High`, and converting with `as Level` are rejected.
- A parameter, result or local of a checked function cannot have the type of a numeric enum. The type of a string enum is accepted, and checked as any string.
- A class method can store and pass on a value of an enum type, but not compare it.

## Namespaces

`namespace Tax { export const rate = 20n; }` puts declarations in an object.

TypeScript generates the code that fills this object. Several blocks with the same name, or a class or function with that name, are merged into one object, so its contents can be spread over a file. An ES module gives names a scope of their own without any generated code.

Declare the members at the top level of a file, and import the file with `import * as Tax from './tax.js'` if you want the prefix. Functions can [call `Tax.f(x)`](supported.md#imports-and-exports) that way.

A namespace is reported even if no checked function uses it, so the command fails, but the functions beside it are still checked. A `declare namespace` is reported only where a checked function uses one of its values.

## Parameter properties

`constructor(private min: number) {}` declares a parameter, a field and an assignment at once.

The field and the assignment are hidden in a parameter list, where a single `private` or `readonly` creates them. TypeScript generates the assignment. A contract is about fields and what is assigned to them, so they should be visible:

```ts
export class Range {
  private readonly min: number;
  private readonly max: number;

  constructor(min: number, max: number) {
    this.min = min;
    this.max = max;
  }

  /** @ensures result === (this.min <= x && x <= this.max) */
  contains(x: number): boolean {
    return this.min <= x && x <= this.max;
  }
}
```

A parameter property in a class with contracts rejects the methods of every class in the file. For a function that [takes an instance](classes.md#read-an-instance-in-a-function), it is an error to read that field. The other fields can be read.

## Objects that look like a class

`const rate: Rate = { get: () => 3 }` puts an object literal where the type names a class.

TypeScript compares types by their members, so it accepts every object that has those of the class. The methods of such an object can do something else than the ones that the class declares. A proof that relies on the contract of `Rate.get` would be wrong for it.

RattleScript takes a value of a class type to be an object that this class or a subclass made. It rejects an object literal or a value of another type, such as an interface, in its place if a [checked method relies on the class](classes.md#objects-of-a-class), also in code that is not checked. It does not find an object that gets there in a less direct way, such as through `any`. The verification guide lists [what it assumes](verification.md#what-you-still-have-to-trust).

Make the object with `new`:

```ts
export class Rate {
  /** @ensures result === 1 */
  get(): number {
    return 1;
  }
}

export class Cart {
  /** @ensures result === 1 */
  read(rate: Rate): number {
    return rate.get();
  }
}

export const start = new Cart().read(new Rate());
```

If plain objects are meant, declare an interface with the fields that the method reads. It accepts an object literal:

```ts
interface Point {
  readonly x: number;
}

export class Box {
  min = 0;

  /** @ensures result === (this.min <= point.x) */
  contains(point: Point): boolean {
    return this.min <= point.x;
  }
}

export const inside = new Box().contains({ x: 1 });
```

## Changing built-ins, prototypes and methods at run time

`Math.max = f`, `Array.prototype.every = f` and `Counter.prototype.next = f` replace code while the program runs.

A proof about a call relies on what the called method does. Any code anywhere in the program could change that, and to exclude it, a checker would have to follow every value in the program.

RattleScript therefore does two things, in the default mode and with `--isolated`:

- It rejects the statements that name what they change, such as those above, `Object.assign(Counter.prototype, methods)` and `Object.defineProperty(Math, 'max', { value: f })`. An error is reported for the functions and methods that [depend on the change](supported.md#code-that-is-not-checked).
- It assumes that nothing else changes a built-in or a method, such as `target[key] = f` or a call of `mixin(Array, methods)`.

The verification guide has [the complete list](verification.md#changes-to-built-ins-prototypes-and-methods). Markers such as `Vector.prototype.isVector = true` change no method and are accepted.

Write a function with a name of its own, or a subclass.
