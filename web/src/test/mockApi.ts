import { vi } from 'vitest';

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Reply = { status?: number; body?: unknown };
type Handler = (call: Call) => Reply | Promise<Reply>;

/** A small stand-in for the server, used only by tests. Keys are "METHOD /path" without /api. */
export function mockApi(routes: Record<string, Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.replace(/^\/api/, ''),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const handler = routes[`${call.method} ${call.path.split('?')[0]}`];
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
