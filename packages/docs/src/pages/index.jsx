import React from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import styles from './index.module.css';

export default function Home() {
  return (
    <Layout description="Check JavaScript and TypeScript contracts in JSDoc or compile verified RattleScript modules.">
      <main className={styles.hero}>
        <div className={styles.inner}>
          <h1>
            Write a contract.
            <br />
            <em>Find the inputs that break it.</em>
          </h1>
          <p>
            RattleScript brings the power of <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a> to
            JavaScript and TypeScript. Write contracts alongside your code and check them before it runs.
          </p>
          <p>
            Can a coupon make the price negative? State the guarantee in JSDoc or a .rts file and let RattleScript check
            every permitted input with Z3.
          </p>
          <div className={styles.cards}>
            <section>
              <h2>JavaScript with JSDoc</h2>
              <p>Add contracts to existing functions with ordinary comments.</p>
              <pre>
                <code>{` * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 * @ensures coupon < price || result === 0n`}</code>
              </pre>
              <Link to="/docs/jsdoc">Check JavaScript →</Link>
            </section>
            <section>
              <h2>RattleScript modules (.rts)</h2>
              <p>Write proof clauses and compile to JavaScript and TypeScript declarations.</p>
              <pre>
                <code>{`requires price >= 0n && coupon >= 0n;
ensures result >= 0n && result <= price;
ensures coupon >= price || result + coupon === price;
ensures coupon < price || result === 0n;`}</code>
              </pre>
              <Link to="/docs/rts">Build a RattleScript module →</Link>
            </section>
          </div>
          <Link className="button button--primary button--lg" to="/docs">
            Try both examples
          </Link>
          <section className={styles.comparison} aria-labelledby="comparison">
            <h2 id="comparison">How RattleScript compares</h2>
            <table aria-labelledby="comparison" tabIndex={0}>
              <thead>
                <tr>
                  <th scope="col">Project</th>
                  <th scope="col">How you specify behavior</th>
                  <th scope="col">Example use</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">
                    <Link to="/docs/verification">RattleScript</Link>
                  </th>
                  <td>
                    JSDoc or imported helpers in JavaScript and TypeScript, or native <code>.rts</code> clauses
                  </td>
                  <td>
                    Prove a discount stays in bounds, then ship JavaScript with optional checks on exported functions.
                  </td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/anthropics/rattle">Anthropic’s Rattle</a>
                  </th>
                  <td>Dependent types and proofs in a Rust-like language</td>
                  <td>Carry correctness guarantees through a verified compiler backend to native machine code.</td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/theoremts/theorem">TheoremTS</a>
                  </th>
                  <td>
                    TypeScript calls to <code>requires</code> and <code>ensures</code>
                  </td>
                  <td>Turn an input that breaks a contract into a regression test for Node.js.</td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/n3m6/formver-ts">formver-ts</a>
                  </th>
                  <td>
                    JSDoc <code>@pre</code> and <code>@post</code> tags on pure TypeScript functions
                  </td>
                  <td>Verify functions during a Bun build and keep runtime checks at public entry points.</td>
                </tr>
                <tr>
                  <th scope="row">
                    <a href="https://github.com/UCSD-PL/refscript">RefScript</a>
                  </th>
                  <td>TypeScript types refined with logical conditions</td>
                  <td>Express that an index is valid for a particular array and infer bounds inside a loop.</td>
                </tr>
              </tbody>
            </table>
            <Link to="/docs/verification#how-it-compares-with-rattle">Compare RattleScript and Rattle in detail →</Link>
          </section>
        </div>
      </main>
    </Layout>
  );
}
