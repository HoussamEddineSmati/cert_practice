/**
 * One active tab per attempt. Web Locks are released by the browser when a tab is closed,
 * refreshed or crashes, so nothing can be left locked. Without them, tabs ask each other over a
 * BroadcastChannel; a dead tab does not answer, and nothing is stored.
 */
import { useCallback, useEffect, useState } from 'react';
import { existingQueue, releaseQueue } from './saveQueue.ts';

export type LockState = 'checking' | 'held' | 'blocked';

interface Callbacks {
  onHeld: () => void;
  /** Another tab holds it, or has taken it. */
  onBlocked: () => void;
}

/** Ends a claim; resolves once the next claim can be made. */
type Release = () => Promise<unknown>;

const RECHECK_MS = 150;
const ASK_MS = 200;

function webLock(name: string, steal: boolean, { onHeld, onBlocked }: Callbacks): Release {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  let cancelled = false;

  const request = async (rechecks: number): Promise<void> => {
    let unavailable = false;
    await navigator.locks.request(name, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
      if (cancelled) return undefined;
      if (!lock) {
        unavailable = true;
        return undefined;
      }
      onHeld();
      return until;
    });
    if (!unavailable || cancelled) return;
    // A page being refreshed may not have let go yet.
    if (rechecks > 0) {
      await new Promise((resolve) => setTimeout(resolve, RECHECK_MS));
      if (!cancelled) return request(rechecks - 1);
      return;
    }
    onBlocked();
  };

  const done = request(2).catch((error: unknown) => {
    if (cancelled) return;
    // Another tab stealing the lock aborts the request. Anything else (site data blocked) means
    // there are no locks to be had, and the exam opens without one.
    if ((error as Error | undefined)?.name === 'AbortError') onBlocked();
    else onHeld();
  });

  return () => {
    cancelled = true;
    release();
    return done;
  };
}

interface Message {
  type: 'who' | 'held' | 'claim';
  from: string;
  to?: string;
  at?: number;
}

export function channelLock(name: string, steal: boolean, { onHeld, onBlocked }: Callbacks): Release {
  const channel = new BroadcastChannel(name);
  const me = Math.random().toString(36).slice(2);
  let state: 'asking' | 'owner' | 'out' = 'asking';
  let claimedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const post = (message: Omit<Message, 'from'>) => channel.postMessage({ ...message, from: me });
  const own = () => {
    if (state !== 'asking') return;
    state = 'owner';
    claimedAt = Date.now();
    post({ type: 'claim', at: claimedAt });
    onHeld();
  };
  const yieldIt = () => {
    clearTimeout(timer);
    state = 'out';
    onBlocked();
  };

  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.type === 'who' && state === 'owner') post({ type: 'held', to: data.from });
    else if (data.type === 'held' && data.to === me && state === 'asking') yieldIt();
    else if (data.type === 'claim' && state === 'owner') {
      // The later claim wins; the id settles a tie.
      const at = data.at ?? 0;
      if (at > claimedAt || (at === claimedAt && data.from > me)) yieldIt();
    }
  };

  if (steal) queueMicrotask(own);
  else {
    post({ type: 'who' });
    timer = setTimeout(own, ASK_MS);
  }

  return () => {
    clearTimeout(timer);
    state = 'out';
    channel.close();
    return Promise.resolve();
  };
}

function claim(name: string, steal: boolean, callbacks: Callbacks): Release {
  if (typeof navigator !== 'undefined' && navigator.locks) return webLock(name, steal, callbacks);
  if (typeof BroadcastChannel !== 'undefined') return channelLock(name, steal, callbacks);
  queueMicrotask(callbacks.onHeld);
  return () => Promise.resolve();
}

interface Holder {
  state: LockState;
  /** Counts acquisitions: each one loads the exam afresh. */
  generation: number;
  users: number;
  listeners: Set<() => void>;
  release: Release;
  unwatch?: () => void;
}

const holders = new Map<string, Holder>();
/** Releases still in progress, so a new claim is not mistaken for another tab's. */
const releasing = new Map<string, Promise<unknown>>();

const lockName = (attemptId: string) => `azp:exam:${attemptId}`;

function notify(holder: Holder) {
  for (const listener of [...holder.listeners]) listener();
}

function start(attemptId: string, holder: Holder, steal: boolean) {
  let ended = false;
  let release: Release | null = null;
  const begin = () => {
    if (ended) return;
    release = claim(lockName(attemptId), steal, {
      onHeld: () => {
        // Whatever this tab queued before is stale; the next queue reads the stored changes.
        if (steal) releaseQueue(attemptId, true);
        holder.state = 'held';
        holder.generation += 1;
        notify(holder);
      },
      onBlocked: () => {
        releaseQueue(attemptId, true);
        holder.state = 'blocked';
        if (!holder.users) drop(attemptId, holder);
        else notify(holder);
      },
    });
  };
  const previous = releasing.get(attemptId);
  if (previous) void previous.then(begin);
  else begin();
  holder.release = () => {
    ended = true;
    return release ? release() : Promise.resolve();
  };
}

function drop(attemptId: string, holder: Holder) {
  if (holders.get(attemptId) !== holder) return;
  holder.unwatch?.();
  holders.delete(attemptId);
  releaseQueue(attemptId);
  const done: Promise<unknown> = holder.release().finally(() => {
    if (releasing.get(attemptId) === done) releasing.delete(attemptId);
  });
  releasing.set(attemptId, done);
}

/** Let go once no screen uses the attempt and this tab is not sending anything for it. */
function settle(attemptId: string, holder: Holder) {
  if (holder.users || holders.get(attemptId) !== holder) return;
  const queue = holder.state === 'held' ? existingQueue(attemptId) : undefined;
  if (!queue?.sending) return drop(attemptId, holder);
  holder.unwatch ??= queue.subscribe(() => {
    if (!queue.sending) settle(attemptId, holder);
  });
}

function retain(attemptId: string): Holder {
  let holder = holders.get(attemptId);
  if (!holder) {
    holder = { state: 'checking', generation: 0, users: 0, listeners: new Set(), release: () => Promise.resolve() };
    holders.set(attemptId, holder);
    start(attemptId, holder, false);
  }
  holder.users += 1;
  holder.unwatch?.();
  holder.unwatch = undefined;
  return holder;
}

export function resetTabLocks() {
  for (const [attemptId, holder] of [...holders]) drop(attemptId, holder);
  releasing.clear();
}

export function useTabLock(attemptId: string) {
  const [lock, setLock] = useState<{ state: LockState; generation: number }>({ state: 'checking', generation: 0 });

  useEffect(() => {
    const holder = retain(attemptId);
    const update = () => setLock({ state: holder.state, generation: holder.generation });
    holder.listeners.add(update);
    update();
    return () => {
      holder.listeners.delete(update);
      holder.users -= 1;
      // Deferred, so an immediate remount (StrictMode) keeps the same claim.
      setTimeout(() => settle(attemptId, holder), 0);
    };
  }, [attemptId]);

  const takeOver = useCallback(() => {
    const holder = holders.get(attemptId);
    if (!holder || holder.state !== 'blocked') return;
    void holder.release();
    holder.state = 'checking';
    notify(holder);
    start(attemptId, holder, true);
  }, [attemptId]);

  return { ...lock, takeOver };
}
