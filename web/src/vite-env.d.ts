/// <reference types="vite/client" />

/** SENTRY_DSN as it was when the app was built; empty when error tracking is off. */
declare const __SENTRY_DSN__: string;
/** True only in a production build made on Vercel, which counts visits. */
declare const __ANALYTICS__: boolean;
