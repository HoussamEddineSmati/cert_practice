import { vi } from 'vitest';
import type { AuthUser } from '../../../shared/contract.ts';

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Reply = { status?: number; body?: unknown };
type Handler = (call: Call) => Reply | Promise<Reply>;

export const signedInUser: AuthUser = {
  id: 'user-1',
  email: 'ada@example.com',
  name: 'Ada Lovelace',
  isAdmin: true,
  hasPassword: true,
  hasGoogle: false,
  emailVerified: true,
  twoFactor: { available: false, enabled: false, confirmed: false },
};
/** Every test is signed in unless it says otherwise. */
const SIGNED_IN: Handler = () => ({ body: { user: signedInUser, googleEnabled: false, emailEnabled: false, remindersEnabled: false } });

const DEFAULTS: Record<string, Handler> = {
  'GET /auth/session': SIGNED_IN,
  'GET /plans': () => ({ body: [] }),
  'GET /account/sessions': () => ({ body: [] }),
};

/** A small stand-in for the server, used only by tests. Keys are "METHOD /path" without /api. */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.replace(/^\/api/, ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    const key = `${call.method} ${call.path.split('?')[0]}`;
    const fallback = !routes[key] && Object.hasOwn(DEFAULTS, key);
    // `calls` is what the screens asked for; the default sign-in and the like are not part of that.
    if (!fallback) calls.push(call);
    const handler = fallback ? DEFAULTS[key] : routes[key];
    const reply = handler
      ? Promise.resolve(handler(call))
      : // Not NOT_FOUND: that code means the attempt is gone, which a test has to say on purpose.
        Promise.resolve({ status: 404, body: { error: { code: 'NO_ROUTE', message: 'No such route in the mock' } } });
    // As the real fetch does: an abort ends the wait, whatever the server does later.
    const aborted = new Promise<never>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
    const { status = 200, body } = await Promise.race([reply, aborted]);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
  return calls;
}
