/**
 * End-to-end tests against the built server and web app, with the real content.
 * Scenarios share one server and temporary database, and run in order.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ENGINE, start } from './harness.mjs';
import a11y from './a11y.e2e.mjs';
import admin from './admin.e2e.mjs';
import answering from './answering.e2e.mjs';
import auth from './auth.e2e.mjs';
import csp from './csp.e2e.mjs';
import landing from './landing.e2e.mjs';
import layout from './layout.e2e.mjs';
import phone from './phone.e2e.mjs';
import publicPages from './public.e2e.mjs';
import reliability from './reliability.e2e.mjs';
import results from './results.e2e.mjs';
import setup from './setup.e2e.mjs';

const env = {};

before(async () => Object.assign(env, await start()));
after(async () => env.stop?.());

/** A test with its own browser profiles, which fails on any console error it did not provoke. */
function scenario(name, run, { timeout = 120_000 } = {}) {
  test(name, { timeout }, async (t) => {
    env.errors.length = 0;
    const allowed = [];
    try {
      await run({
        allow: (pattern) => allowed.push(pattern),
        /** A line for the output, such as a measurement. */
        note: (text) => t.diagnostic(text),
        /** A check the engine cannot make is named in the output, with why. */
        skip: (reason) => t.diagnostic(`not checked on ${ENGINE}: ${reason}`),
      });
    } catch (error) {
      if (env.errors.length) t.diagnostic(`console: ${env.errors.join('\n')}`);
      throw error;
    } finally {
      await env.closeAll();
    }
    assert.deepEqual(env.errors.filter((line) => !allowed.some((pattern) => pattern.test(line))), [], 'console errors');
  });
}

for (const suite of [setup, answering, results, reliability, admin, layout, landing, publicPages, auth, csp, phone, a11y]) suite(scenario, env);
