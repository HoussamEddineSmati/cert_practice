/**
 * Vercel entry point. It refuses to start without APP_PASSWORD, TURSO_DATABASE_URL and
 * TURSO_AUTH_TOKEN; see "Hosting on Vercel" in the README.
 */
import { hostedHandler } from '../server/dist/server/src/hosted.js';

const handle = hostedHandler();

export default function handler(request, response) {
  return handle(request, response);
}
