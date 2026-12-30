/**
 * Vercel entry point for a private trial. The database is in the function's temporary directory, so
 * accounts and progress are lost whenever Vercel replaces the instance.
 */
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildApp } from '../server/dist/server/src/app.js';
import { loadConfig } from '../server/dist/server/src/config.js';

const password = process.env.APP_PASSWORD ?? '';
// Fail closed: without a password the whole app, admin screens included, would be public.
if (password.length < 12) throw new Error('APP_PASSWORD must be set to at least 12 characters');

// loadConfig also reads the Google, PUBLIC_URL and ADMIN_EMAILS settings from the project's variables.
const config = { ...loadConfig(), dbPath: path.join(tmpdir(), 'azure-practice.db') };
const app = await buildApp({ config, logger: true, password });
await app.ready();

export default function handler(request, response) {
  app.server.emit('request', request, response);
}
