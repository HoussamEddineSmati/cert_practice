/** Imported first, so that errors while the rest of the app loads are heard. */
import { startErrorTracking } from './errors.ts';

// Empty unless SENTRY_DSN was set for the build; then this block, and Sentry with it, is left out.
if (__SENTRY_DSN__) {
  startErrorTracking(() => import('./sentry.ts').then((sentry) => sentry.connect(__SENTRY_DSN__)));
}
