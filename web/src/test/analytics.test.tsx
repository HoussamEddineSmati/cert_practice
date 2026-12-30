/** Visitor statistics: what leaves the page, and that a build off Vercel counts nothing. */
import { act, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageViews, scrubEvent, scrubPath } from '../monitoring/analytics.tsx';
import { renderApp } from './helpers.tsx';
import { mockApi } from './mockApi.ts';

const ID = '3f2b1c9a-7d4e-4a11-9c55-0f6e2a8b1d34';

describe('scrubbing', () => {
  it.each([
    ['/', '/'],
    ['/certifications/AI-200', '/certifications/AI-200'],
    ['/sample/AI-200', '/sample/AI-200'],
    ['/certifications?q=ada%40example.com&level=Associate', '/certifications'],
    ['/login?next=%2Fexam%2Fabc', '/login'],
    ['/#practice-tests', '/'],
    [`/exam/${ID}`, '/exam/[id]'],
    [`/exam/${ID}/result`, '/exam/[id]/result'],
    [`/exam/${ID}/review?show=incorrect#q-3`, '/exam/[id]/review'],
    [`/EXAM/${ID}/`, '/exam/[id]/'],
  ])('%s is sent as %s', (path, sent) => {
    expect(scrubPath(path)).toBe(sent);
  });

  it('cleans the address of an event and keeps the rest', () => {
    const url = `https://championcert.example/exam/${ID}/review?show=flagged#q-2`;
    expect(scrubEvent({ type: 'pageview', url })).toEqual({
      type: 'pageview',
      url: 'https://championcert.example/exam/[id]/review',
    });
  });

  it('drops an event whose address cannot be read', () => {
    expect(scrubEvent({ type: 'pageview', url: 'http://[' })).toBeNull();
  });
});

describe('page views', () => {
  let go: NavigateFunction;
  function Steer() {
    go = useNavigate();
    return null;
  }
  const scripts = () => [...document.querySelectorAll('script[src*="/_vercel/"]')];
  const queued = () => window.vaq ?? [];
  const views = () => queued().filter(([name]) => name === 'pageview').map(([, value]) => value);
  const forget = () => {
    delete window.va;
    delete window.vaq;
    delete window.vam;
    scripts().forEach((node) => node.remove());
  };
  beforeEach(forget);
  afterEach(forget);

  const mount = (path: string) =>
    render(
      <StrictMode>
        <MemoryRouter initialEntries={[path]}>
          <Steer />
          <PageViews />
        </MemoryRouter>
      </StrictMode>,
    );

  it("adds the site's own script once, with the scrubbing registered first", () => {
    mount(`/exam/${ID}?x=1`);
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]).toHaveAttribute('src', '/_vercel/insights/script.js');
    expect(scripts()[0]).toHaveAttribute('data-disable-auto-track', '1');
    expect(queued()[0]).toEqual(['beforeSend', scrubEvent]);
    expect(views()).toEqual([{ path: '/exam/[id]' }]);
  });

  it('counts each page once, redirects included, and not a change of filter', async () => {
    mount('/sample');
    await act(async () => void go('/sample/AI-200', { replace: true }));
    await act(async () => void go('/sample/AI-200?again=1'));
    await act(async () => void go(`/exam/${ID}/result`));
    expect(views()).toEqual([{ path: '/sample' }, { path: '/sample/AI-200' }, { path: '/exam/[id]/result' }]);
    expect(scripts()).toHaveLength(1);
    expect(document.cookie).toBe('');
  });

  it('never breaks the page when the script misbehaves', async () => {
    window.va = () => {
      throw new Error('blocked');
    };
    mount('/');
    await act(async () => void go('/certifications'));
    expect(scripts().length).toBeLessThanOrEqual(1);
  });

  it('is not part of the app unless the build is for Vercel production', async () => {
    vi.stubGlobal('scrollTo', () => {});
    mockApi({ 'GET /certifications': () => ({ body: [] }) });
    renderApp('/certifications');
    await screen.findByRole('heading', { level: 1, name: 'Exams Library' });
    expect(scripts()).toHaveLength(__ANALYTICS__ ? 1 : 0);
  });
});
