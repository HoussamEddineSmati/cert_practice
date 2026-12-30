/** Error tracking: what is held, what is ignored, and what must never leave the browser. */
import type { makeFetchTransport } from '@sentry/browser';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../api/client.ts';
import { ErrorBoundary } from '../components/ErrorBoundary.tsx';
import { captureError, isExpected, startErrorTracking } from '../monitoring/errors.ts';
import { connect, scrubBreadcrumb, scrubText, scrubUrl } from '../monitoring/sentry.ts';

let stop = () => {};
afterEach(() => stop());

/** Tracking started, with the download held until `arrive` is called. */
function tracking(send = vi.fn()) {
  let arrive!: () => Promise<void>;
  stop = startErrorTracking(
    () => Promise.resolve(send),
    (run) => {
      arrive = async () => {
        run();
        await new Promise((resolve) => setTimeout(resolve));
      };
    },
  );
  return { send, arrive };
}

const rejected = (reason: unknown) => window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));

describe('collecting errors', () => {
  it('does nothing when tracking is off', () => {
    expect(() => captureError(new Error('nobody listens'))).not.toThrow();
  });

  it('holds what happens before the client has arrived, then sends it', async () => {
    const { send, arrive } = tracking();
    const early = [new Error('thrown'), new Error('rejected')];
    window.dispatchEvent(new ErrorEvent('error', { error: early[0] }));
    rejected(early[1]);
    window.dispatchEvent(new ErrorEvent('error', { message: 'Script error.' }));
    expect(send).not.toHaveBeenCalled();
    await arrive();
    expect(send.mock.calls.map(([error]) => error)).toEqual(early);
    captureError(new Error('later'));
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('ignores refusals, aborts and being offline, not server faults', () => {
    for (const status of [0, 400, 401, 404, 429]) expect(isExpected(new ApiRequestError(status, 'X', 'x'))).toBe(true);
    expect(isExpected(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isExpected(new TypeError('Failed to fetch'))).toBe(true);
    expect(isExpected(new TypeError('x is not a function'))).toBe(false);
    expect(isExpected(new ApiRequestError(500, 'INTERNAL', 'x'))).toBe(false);
  });

  it('gets the errors the error boundary catches', async () => {
    const { send, arrive } = tracking();
    await arrive();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = (): never => {
      throw new Error('render fault');
    };
    render(
      <ErrorBoundary>
        <Broken />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('This page stopped working');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ message: 'render fault' }));
  });

  it('carries on when the client cannot be loaded or itself fails', async () => {
    let run = () => {};
    stop = startErrorTracking(
      () => Promise.reject(new Error('blocked')),
      (later) => (run = later),
    );
    captureError(new Error('held'));
    run();
    await new Promise((resolve) => setTimeout(resolve));
    expect(() => captureError(new Error('after'))).not.toThrow();

    const { arrive } = tracking(
      vi.fn(() => {
        throw new Error('the client broke');
      }),
    );
    await arrive();
    expect(() => captureError(new Error('x'))).not.toThrow();
  });
});

describe('what Sentry is given', () => {
  it('strips queries, hashes, addresses and quoted JSON', () => {
    expect(scrubUrl('https://x.test/login?next=%2Fa#b')).toBe('https://x.test/login');
    expect(scrubText('GET /api/admin/questions?search=secret#top failed for ada@example.com')).toBe(
      'GET /api/admin/questions failed for [email]',
    );
    expect(scrubText('Unexpected token \'x\', "xq-single: secret" is not valid JSON')).not.toContain('secret');
  });

  it.each([
    ['one unbroken word', 'a'.repeat(80_000)],
    ['at signs', 'a@'.repeat(40_000)],
    ['slashes', '/'.repeat(80_000)],
    ['quotes', '" '.repeat(40_000)],
  ])('is quick on 80,000 characters of %s', (_, text) => {
    const started = performance.now();
    expect(scrubText(text).length).toBeLessThanOrEqual(500);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('leaves no half of an address or token where it cuts a long message', () => {
    // Long addresses shrink to "[email]", which brings the cut within the 500 characters kept.
    const filler = `${'x'.repeat(190)}@example.com `.repeat(9);
    for (const word of ['secret.person@example.com', 'secret-token-0123456789']) {
      for (let inside = 1; inside < word.length; inside += 1) {
        const lead = `${filler}${'-'.repeat(2000 - filler.length - inside - 1)} `;
        const scrubbed = scrubText(`${lead}${word} ${'y'.repeat(80_000)}`);
        expect(scrubbed).toContain('[cut]');
        expect(scrubbed).not.toContain('se');
      }
    }
  });

  it('hides quoted JSON even when the cut would remove what marks it', () => {
    expect(scrubText(`Unexpected token 'x', "secret ${'z '.repeat(40_000)}" is not valid JSON`)).toBe(
      "Unexpected token 'x', [text] is not valid JSON",
    );
  });

  it('still hides an address with two at signs', () => {
    expect(scrubText('failed for secret@ada@example.com')).toBe('failed for [email]');
  });

  it('keeps requests and navigation only, without their queries', () => {
    expect(scrubBreadcrumb({ category: 'ui.click', message: 'button > "My answer"' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'ui.input', message: 'input[name=email]' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'console', message: 'ada@example.com' })).toBeNull();
    expect(scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url: '/api/a?q=secret', body: 'secret' } })?.data).toEqual({
      method: 'GET',
      url: '/api/a',
      status_code: undefined,
    });
    expect(scrubBreadcrumb({ category: 'navigation', data: { from: '/?a=1', to: '/login#x' } })?.data).toEqual({
      from: '/',
      to: '/login',
    });
  });

  it('sends an error without anything personal in it', async () => {
    const sent: string[] = [];
    const transport = (() => ({
      send: async (envelope: unknown) => {
        sent.push(JSON.stringify(envelope));
        return {};
      },
      flush: async () => true,
    })) as typeof makeFetchTransport;

    window.history.pushState({}, '', '/login?next=secret-query#secret-hash');
    const send = connect('https://key@sentry.invalid/1', transport);
    document.body.innerHTML = '<button>secret-label</button>';
    document.querySelector('button')!.click();
    console.log('secret-console');
    window.history.pushState({}, '', '/signup?email=secret-email');

    send(new Error('Could not place ada@example.com'));
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    send({ answer: 'secret-answer', email: 'ada@example.com' });
    await vi.waitFor(() => expect(sent).toHaveLength(2));

    const all = sent.join('\n');
    expect(all).toContain('Could not place [email]');
    expect(all).toContain('A value that is not an Error was thrown (object)');
    expect(all).toContain('"infer_ip":"never"');
    expect(all).toContain('"category":"navigation"');
    expect(all).not.toMatch(/secret|ada@example|"user":|"category":"(ui|console)/);
  });
});
