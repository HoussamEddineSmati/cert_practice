import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import type { AuthState, AuthUser } from '../../../../shared/contract.ts';
import { isApiError, nextSession, onTwoFactorRequired, onUnauthenticated, sessionGeneration } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { ErrorState, Skeleton } from '../../components/States.tsx';
import {
  adoptUser,
  announce,
  AUTH_KEY,
  clearAttemptData,
  currentUserId,
  dropTabState,
  storedUserId,
  USER_KEY,
} from './account.ts';

interface Session {
  user: AuthUser | null;
  googleEnabled: boolean;
  /** The server can send account emails. */
  emailEnabled: boolean;
  /** Study reminders are sent. */
  remindersEnabled: boolean;
  /** The session ended under the person: nobody chose to sign out. */
  expired: boolean;
  /** The page signed out from: going back to it is not asked for after the next sign-in. */
  leftFrom: string | null;
}

interface Auth extends Session {
  /** Sends a sign-in or sign-up, then checks that the browser kept the session. */
  signIn: (send: () => Promise<unknown>) => Promise<void>;
  signOut: () => Promise<void>;
  /** Takes in what the server now says about the session, after the account has changed. */
  update: (session: AuthState) => void;
  /** Set while signing out, when a lost session is expected and is not news. */
  leaving: RefObject<boolean>;
}

type State = { status: 'loading' } | { status: 'error'; error: unknown } | ({ status: 'ready' } & Session);

export class CookiesBlockedError extends Error {
  constructor() {
    super('Your browser is blocking cookies, so you cannot stay signed in. Allow cookies for this site, then try again.');
    this.name = 'CookiesBlockedError';
  }
}

/** A refusal this soon after the server has said the session stands is believed. */
const RECHECK_AGAIN_MS = 30_000;

const AuthContext = createContext<Auth | null>(null);

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('useAuth needs an AuthProvider');
  return auth;
}

const signedOut = (state: State, how: { expired: boolean; leftFrom: string | null }): State =>
  state.status === 'ready' && state.user ? { ...state, user: null, ...how } : state;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const leaving = useRef(false);
  const request = useRef<AbortController | null>(null);
  const { pathname } = useLocation();
  const here = useRef(pathname);
  here.current = pathname;
  const shownUser = useRef<string | null>(null);
  shownUser.current = state.status === 'ready' ? (state.user?.id ?? null) : null;
  /** This page has had no answer about its session yet. */
  const unanswered = useRef(true);
  const rechecking = useRef(false);
  const confirmedAt = useRef(-Infinity);

  const apply = useCallback(({ user, googleEnabled, emailEnabled, remindersEnabled }: AuthState) => {
    // Before anything of this account is shown.
    if (user) adoptUser(user.id);
    setState({ status: 'ready', user, googleEnabled, emailEnabled, remindersEnabled, expired: false, leftFrom: null });
  }, []);

  const load = useCallback(() => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState({ status: 'loading' });
    api.session(controller.signal).then(
      (session) => {
        if (controller.signal.aborted) return;
        apply(session);
        // Signing in with Google ends in a page load, not in signIn below. Only a page's first answer
        // is announced, so a tab that asks again on hearing it never answers back.
        if (unanswered.current && session.user) announce('in');
        unanswered.current = false;
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setState({ status: 'error', error });
      },
    );
  }, [apply]);

  useEffect(() => {
    load();
    return () => request.current?.abort();
  }, [load]);

  /** `userId` has taken over this browser. */
  const switchTo = useCallback(
    (userId: string) => {
      // At once: nothing queued here may be sent or stored under the other account.
      if (currentUserId() !== null && currentUserId() !== userId) dropTabState();
      load();
    },
    [load],
  );

  // A 401 may be for a cookie replaced a moment ago, as by changing the password in another tab, so
  // the session is asked about once before it is taken to have ended.
  useEffect(
    () =>
      onUnauthenticated(() => {
        const userId = shownUser.current;
        if (leaving.current || rechecking.current || userId === null) return;
        const end = () => setState((current) => signedOut(current, { expired: true, leftFrom: null }));
        if (Date.now() - confirmedAt.current < RECHECK_AGAIN_MS) return end();

        rechecking.current = true;
        const asked = sessionGeneration();
        /** Nobody has signed in or out since, here or by choice. */
        const current = () => sessionGeneration() === asked && !leaving.current;
        void api
          .session()
          .then(
            (session) => {
              if (!current()) return;
              if (!session.user) return end();
              if (session.user.id !== userId) return switchTo(session.user.id);
              confirmedAt.current = Date.now();
              // Also sends again what could not be saved.
              apply(session);
            },
            () => {
              if (current()) end();
            },
          )
          .finally(() => {
            rechecking.current = false;
          });
      }),
    [apply, switchTo],
  );

  // The twelve hours a code counts for can run out while the question bank is open.
  useEffect(
    () =>
      onTwoFactorRequired(() =>
        setState((current) =>
          current.status === 'ready' && current.user
            ? { ...current, user: { ...current.user, twoFactor: { ...current.user.twoFactor, enabled: true, confirmed: false } } }
            : current,
        ),
      ),
    [],
  );

  // Signing in or out in another tab: what is shown here may be someone else's by now.
  useEffect(() => {
    const changed = ({ key, newValue }: StorageEvent) => {
      if (key === AUTH_KEY && newValue?.startsWith('out:')) {
        clearAttemptData();
        nextSession();
        setState((current) => signedOut(current, { expired: false, leftFrom: here.current }));
      } else if (key === AUTH_KEY || key === USER_KEY) {
        const stored = storedUserId();
        if (stored !== null && stored !== shownUser.current) switchTo(stored);
      }
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [switchTo]);

  const signIn = useCallback(
    async (send: () => Promise<unknown>) => {
      await send();
      const session = await api.session();
      if (!session.user) throw new CookiesBlockedError();
      apply(session);
      announce('in');
    },
    [apply],
  );

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch (error) {
      // No session left to end.
      if (!isApiError(error, 'UNAUTHENTICATED')) throw error;
    }
    clearAttemptData();
    nextSession();
    announce('out');
    setState((current) => signedOut(current, { expired: false, leftFrom: here.current }));
  }, []);

  const value = useMemo<Auth | null>(
    () => (state.status === 'ready' ? { ...state, signIn, signOut, update: apply, leaving } : null),
    [state, signIn, signOut, apply],
  );

  if (!value) {
    return (
      <main className="exam-loading">
        {state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={load} title="The app could not start" />
        ) : (
          <Skeleton rows={4} label="Loading" />
        )}
      </main>
    );
  }
  return <AuthContext value={value}>{children}</AuthContext>;
}
