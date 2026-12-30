import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { resetAccount } from '../features/auth/account.ts';
import { resetQueues } from '../features/exam/saveQueue.ts';
import { resetTabLocks } from '../features/exam/tabLock.ts';
import { resetUnanswered } from '../lib/useStartAttempt.ts';
import { fakeLocks } from './locks.ts';

// jsdom has no Web Locks.
beforeEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: fakeLocks() });
});

// jsdom has no modal dialog support.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

afterEach(() => {
  cleanup();
  resetTabLocks();
  resetQueues();
  resetUnanswered();
  resetAccount();
  localStorage.clear();
});
