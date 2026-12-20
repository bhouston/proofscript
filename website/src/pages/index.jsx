import React from 'react';
import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import styles from './index.module.css';

export default function Home() {
  return (
    <Layout description="Check JavaScript contracts in JSDoc or compile verified RattleScript modules.">
      <main className={styles.hero}>
        <div className={styles.inner}>
          <h1>
            Write a contract.
            <br />
            <em>Find the inputs that break it.</em>
          </h1>
          <p>
            Can a coupon make the price negative? State the guarantee in JSDoc or a .rts file and let RattleScript check
            every permitted input with Z3.
          </p>
          <div className={styles.cards}>
            <section>
              <h2>JavaScript with JSDoc</h2>
              <p>Add contracts to existing functions with ordinary comments.</p>
              <pre>
                <code>{' * @requires price >= 0n && coupon >= 0n\n * @ensures result >= 0n'}</code>
              </pre>
              <Link to="/docs/jsdoc">Check JavaScript →</Link>
            </section>
            <section>
              <h2>RattleScript modules (.rts)</h2>
              <p>Write proof clauses and compile to JavaScript and TypeScript declarations.</p>
              <pre>
                <code>{'requires price >= 0n && coupon >= 0n;\nensures result >= 0n;'}</code>
              </pre>
              <Link to="/docs/rts">Build a RattleScript module →</Link>
            </section>
          </div>
          <Link className="button button--primary button--lg" to="/docs">
            Try both examples
          </Link>
        </div>
      </main>
    </Layout>
  );
}
