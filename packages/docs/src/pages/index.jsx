import React from 'react';
import Layout from '@theme/Layout';
import CodeBlock from '@theme/CodeBlock';
import Link from '@docusaurus/Link';
import styles from './index.module.css';

const contract = `/**
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}`;

const fix = `export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}`;

const nativeModule = `export function amountDue(
  price: bigint,
  coupon: bigint,
  credit: bigint,
): bigint
  requires coupon >= 0n && coupon <= price;
  requires credit >= 0n && credit <= price;
  ensures result >= 0n;
{
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}`;

function Terminal({ label, command, children }) {
  return (
    <pre className={styles.terminal} role="region" aria-label={label} tabIndex={0}>
      <code>
        <span className={styles.prompt}>$ </span>
        {command}
        {'\n'}
        {children}
      </code>
    </pre>
  );
}

const rattle = <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a>;

export default function Home() {
  return (
    <Layout
      title="Find the inputs that break your JavaScript"
      description="Write a contract in a comment on ordinary JavaScript or TypeScript and get an input that breaks it. RattleScript is an experimental static verifier that runs locally."
    >
      <main className={styles.page}>
        <section className={styles.hero}>
          <div className={styles.intro}>
            <h1>
              Write a contract in a comment.
              <br />
              <em>Get the input that breaks it.</em>
            </h1>
            <p className={styles.lead}>
              RattleScript checks JavaScript and TypeScript against every input your contract permits, within its model.
              JSDoc contracts are comments and add nothing at runtime.
            </p>
            <CodeBlock language="bash" className={styles.install}>
              npm install --save-dev @rattlescript/cli
            </CodeBlock>
            <div className={styles.actions}>
              <Link className="button button--primary button--lg" to="/playground">
                Try it in the browser
              </Link>
              <Link className="button button--outline button--primary button--lg" to="/docs/tutorial">
                Follow the tutorial
              </Link>
            </div>
            <p className={styles.status}>
              Experimental. Covers <Link to="/docs/supported">a subset of the language</Link>. Runs locally with the Z3
              solver.
            </p>
          </div>
          <div className={styles.demo}>
            <CodeBlock language="js" title="checkout.js" metastring="{8}">
              {contract}
            </CodeBlock>
            <Terminal label="Failing check" command="npx rts check checkout.js">
              <span className={styles.fail}>checkout.js:8:13{'  '}Postcondition failed</span>
              {'\n  8 |  * @ensures result >= 0n\n    |             '}
              <span className={styles.fail}>^</span>
              {'\n  Counterexample  '}
              <strong>price = 1, coupon = 1, credit = 1, $result = -1</strong>
              {'\n0 verified, 1 diagnostics'}
            </Terminal>
            <p className={styles.caption}>
              The coupon and the credit are each valid alone. Used together, the shop owes the customer.
            </p>
          </div>
        </section>

        <section aria-labelledby="entry-points">
          <h2 id="entry-points">Two ways to write a contract</h2>
          <div className={styles.columns}>
            <div>
              <h3>JSDoc, on the code you have</h3>
              <p>
                Add <code>@requires</code> and <code>@ensures</code> to an existing function. There is no build step.
                Some loops also need an imported <code>invariant()</code> call, which does run. Here is the fix, under
                the same comment:
              </p>
              <CodeBlock language="js" title="checkout.js">
                {fix}
              </CodeBlock>
              <Terminal label="Passing check" command="npx rts check checkout.js">
                <span className={styles.pass}>✓ amountDue</span>
                {
                  '\n  2 preconditions, 1 postcondition, 0 return refinements, built-in checks passed, number defaults to float64\n1 verified, 0 diagnostics'
                }
              </Terminal>
              <Link to="/docs/jsdoc">Check JavaScript and TypeScript</Link>
            </div>
            <div>
              <h3>.rts modules, for new code</h3>
              <p>
                Write contracts as part of the function signature. <code>npx rts build checkout.rts</code> checks them,
                then emits plain JavaScript and a <code>.d.ts</code> file.
              </p>
              <CodeBlock language="ts" title="checkout.rts">
                {nativeModule}
              </CodeBlock>
              <Link to="/docs/rts">Write a RattleScript module</Link>
            </div>
          </div>
        </section>

        <section aria-labelledby="difference">
          <h2 id="difference">What types and tests miss here</h2>
          <dl className={styles.difference}>
            <div>
              <dt>Types</dt>
              <dd>
                <code>amountDue</code> returns a <code>bigint</code>. So is <code>-1n</code>. The type is right and the
                total is wrong.
              </dd>
            </div>
            <div>
              <dt>Tests</dt>
              <dd>
                <code>amountDue(100n, 10n, 20n)</code> returns <code>70n</code>, as expected. The bug stays hidden until
                someone thinks to try a large coupon with a large credit.
              </dd>
            </div>
            <div>
              <dt>Contracts</dt>
              <dd>
                <code>result &gt;= 0n</code> covers every permitted price, coupon and credit. The solver looks for one
                that breaks it.
              </dd>
            </div>
          </dl>
          <p>
            Keep your types and tests. A contract is also short enough to review when an AI wrote the function under it.{' '}
            <Link to="/docs/ai-agents">Use RattleScript with coding agents</Link>
          </p>
        </section>

        <section aria-labelledby="case-studies">
          <h2 id="case-studies">Case studies</h2>
          <div className={styles.columns}>
            <div>
              <h3>
                <Link to="/docs/case-studies/threejs">Three.js: a midpoint in the wrong place</Link>
              </h3>
              <p>
                Take a line from 1 to 5 and store its midpoint in its own start point. In Three.js r188,{' '}
                <code>line.at(0.5, line.start)</code> gives 4. The midpoint is 3. Running the code exposed it, and the
                solver then confirmed it from a contract.
              </p>
            </div>
            <div>
              <h3>
                <Link to="/docs/case-studies/checkout">Checkout: money that has to add up</Link>
              </h3>
              <p>
                Five short functions, each with a bug we planted and unit tests that pass. The solver finds an input
                that breaks each one, such as a one-cent bill split into two shares of zero.
              </p>
            </div>
          </div>
        </section>

        <section aria-labelledby="limits">
          <h2 id="limits">What it does not do</h2>
          <ul className={styles.limits}>
            <li>
              <strong>It does not prove your program correct.</strong> It checks the contracts you wrote and built-in
              safety rules such as array bounds. A weak contract can pass on wrong code.
            </li>
            <li>
              <strong>It does not cover all of JavaScript.</strong> There is no support yet for <code>null</code>,{' '}
              <code>throw</code>, <code>async</code> or arrays of objects.{' '}
              <Link to="/docs/supported">See what is supported</Link>
            </li>
            <li>
              <strong>It does not guard your callers at runtime.</strong> JSDoc contracts are comments, so validate
              outside input yourself.
            </li>
            <li>
              <strong>It does not verify itself.</strong> You trust the translator, Z3, the JavaScript emitter and the
              runtime. <Link to="/docs/verification#what-you-still-have-to-trust">Read the trust assumptions</Link>
            </li>
          </ul>
        </section>

        <section aria-labelledby="comparison">
          <h2 id="comparison">How it compares</h2>
          <p>
            RattleScript is inspired by {rattle}, a research preview of a Rust-like language whose verified backend
            carries proofs from its intermediate representation to x86-64 executables. RattleScript has no verified
            backend. It is an independent project, not affiliated with or endorsed by Anthropic.
          </p>
          <div className={styles.tableWrap} role="region" aria-labelledby="comparison" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col">You write</th>
                  <th scope="col">What sets it apart</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">RattleScript</th>
                  <td>
                    JSDoc tags on JS and TS, or <code>.rts</code> modules
                  </td>
                  <td>
                    Models <code>number</code> as binary64 floating point by default, with opt-in safe integers.
                  </td>
                </tr>
                <tr>
                  <th scope="row">{rattle}</th>
                  <td>Contracts and proofs in a Rust-like language</td>
                  <td>
                    Its verified backend carries proofs from its intermediate representation to x86-64 executables.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/levjj/esverify">esverify</a>
                  </th>
                  <td>
                    <code>requires()</code> and <code>ensures()</code> calls in JavaScript
                  </td>
                  <td>
                    The closest JavaScript precedent. A research prototype that supports closures and higher-order
                    functions.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/theoremts/theorem">Theorem</a>
                  </th>
                  <td>
                    <code>requires()</code> and <code>ensures()</code> calls in TypeScript
                  </td>
                  <td>Also scans unannotated code for risks and suggests contracts.</td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/n3m6/formver-ts">formver-ts</a>
                  </th>
                  <td>
                    JSDoc <code>@pre</code> and <code>@post</code> tags on pure TypeScript functions
                  </td>
                  <td>A small proof kernel checks each result. Bun plugin, safe integers only.</td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/UCSD-PL/refscript">RefScript</a>
                  </th>
                  <td>Refinement types in TypeScript</td>
                  <td>A research checker behind a PLDI 2016 paper. Last updated in 2019.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <Link to="/docs/verification#how-it-compares-with-rattle">Compare RattleScript and Rattle in detail</Link>
        </section>
      </main>
    </Layout>
  );
}
