import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { removeTempDirs, signUp, writeContent, writeJson } from './helpers.js';

const password = 'correct horse: battery';
const basic = (value: string) => `Basic ${Buffer.from(`me:${value}`).toString('base64')}`;
const host = 'trial.example';

describe('password-protected hosting', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const contentDir = writeContent({});
    writeJson(contentDir, 'web/index.html', '<h1>shell</h1>');
    app = await buildApp({ config: { contentDir, dbPath: ':memory:', webDist: path.join(contentDir, 'web') }, password });
  });
  afterEach(async () => {
    await app.close();
    removeTempDirs();
  });

  it('refuses every page and API call without the password', async () => {
    for (const url of ['/', '/admin', '/api/health', '/api/admin/questions', '/missing.js']) {
      for (const authorization of [undefined, basic('wrong'), 'Basic', 'Bearer x', `Basic ${Buffer.from(password).toString('base64')}`]) {
        const response = await app.inject({ url, headers: { host, ...(authorization && { authorization }) } });
        expect(response.statusCode, `${url} ${authorization}`).toBe(401);
        expect(response.headers['www-authenticate']).toMatch(/^Basic /);
      }
    }
  });

  it('refuses the password on localhost too when it is missing', async () => {
    expect((await app.inject({ url: '/api/health', headers: { host: 'localhost' } })).statusCode).toBe(401);
  });

  it('serves the app on any host with the password', async () => {
    const headers = { host, authorization: basic(password) };
    expect((await app.inject({ url: '/api/health', headers })).json()).toEqual({ ok: true });
    expect((await app.inject({ url: '/admin', headers })).body).toContain('shell');
  });

  it('accepts changes from its own origin only', async () => {
    const cookie = await signUp(app, 'me@example.com', { host, authorization: basic(password) });
    const reset = (origin: string) =>
      app.inject({
        method: 'POST',
        url: '/api/progress/reset',
        headers: { host, origin, cookie, authorization: basic(password) },
        payload: { examCode: null, confirm: 'RESET' },
      });
    expect((await reset(`https://${host}`)).statusCode).toBe(200);
    for (const origin of ['https://evil.example', 'http://localhost:5310', 'null']) {
      expect((await reset(origin)).statusCode, origin).toBe(403);
    }
  });
});
