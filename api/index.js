/**
 * Vercel entry point. Without APP_PASSWORD, TURSO_DATABASE_URL and TURSO_AUTH_TOKEN it serves nothing
 * but 503; see "Hosting on Vercel" in the README.
 */
import { vercelHandler } from '../server/dist/server/src/hosted.js';

const handle = vercelHandler();

export default function handler(request, response) {
  return handle(request, response);
}
