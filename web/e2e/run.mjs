/**
 * End-to-end tests against the built server and web app, with the real content.
 * Scenarios share one server and temporary database, and run in order.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { ENGINE, start } from './harness.mjs';
import a11y from './a11y.e2e.mjs';
import account from './account.e2e.mjs';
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
import study from './study.e2e.mjs';

const env = {};

/** In GitHub Actions a failure is also an annotation, readable on the run's page without the log. */
function annotate(name, reason) {
  if (!process.env.GITHUB_ACTIONS) return;
  const lines = stripVTControlCharacters(String(reason?.message ?? reason))
    .split('\n')
    .filter((line) => line.trim())
    .slice(0, 12);
  const message = [name, ...lines].join('\n').slice(0, 3000);
  console.log(`::error::${message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`);
}

before(async () => {
  try {
    Object.assign(env, await start());
  } catch (error) {
    annotate('The browser tests could not start', error);
    throw error;
  }
});
after(async () => env.stop?.());

/** A test with its own browser profiles, which fails on any console error it did not provoke. */
function scenario(name, run, { timeout = 120_000 } = {}) {
  test(name, { timeout }, async (t) => {
    env.errors.length = 0;
    const allowed = [];
    // A time-out ends the test with nothing thrown in here.
    const timedOut = () => annotate(name, `Timed out after ${timeout / 1000} s`);
    t.signal.addEventListener('abort', timedOut);
    try {
      await run({
        allow: (pattern) => allowed.push(pattern),
        /** A line for the output, such as a measurement. */
        note: (text) => t.diagnostic(text),
        /** A check the engine cannot make is named in the output, with why. */
        skip: (reason) => t.diagnostic(`not checked on ${ENGINE}: ${reason}`),
      });
      await env.closeAll();
      assert.deepEqual(env.errors.filter((line) => !allowed.some((pattern) => pattern.test(line))), [], 'console errors');
    } catch (error) {
      if (env.errors.length) t.diagnostic(`console: ${env.errors.join('\n')}`);
      if (!t.signal.aborted) annotate(name, error);
      throw error;
    } finally {
      t.signal.removeEventListener('abort', timedOut);
      await env.closeAll();
    }
  });
}

for (const suite of [setup, answering, results, reliability, admin, layout, landing, publicPages, auth, study, account, csp, phone, a11y]) suite(scenario, env);
