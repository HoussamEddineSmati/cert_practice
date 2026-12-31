import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderApp, sleep } from './helpers.tsx';
import { mockApi } from './mockApi.ts';

const act = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
const actBefore = act.IS_REACT_ACT_ENVIRONMENT;
afterEach(() => {
  act.IS_REACT_ACT_ENVIRONMENT = actBefore;
});

describe('moving to another page', () => {
  it('has moved focus before the page can be used, and then leaves it where the person puts it', async () => {
    window.scrollTo = vi.fn();
    mockApi({ 'GET /certifications': () => ({ body: [] }) });
    renderApp('/sample');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const link = within(nav).getByRole('link', { name: 'Exams Library' });

    // Without act, React runs its effects in their own time, as in a browser.
    act.IS_REACT_ACT_ENVIRONMENT = false;
    let focusedOnArrival: Element | null = null;
    const arrived = new Promise<HTMLElement>((resolve) => {
      const observer = new MutationObserver(() => {
        const box = document.querySelector<HTMLElement>('input[type="search"]');
        if (!box) return;
        observer.disconnect();
        focusedOnArrival = document.activeElement;
        // The first thing that can happen once the page is there: someone goes to the search box.
        box.focus();
        resolve(box);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    link.click();
    const box = await arrived;
    await sleep(50);

    expect(box).toHaveFocus();
    expect(focusedOnArrival).toBe(screen.getByRole('main'));
  });
});
