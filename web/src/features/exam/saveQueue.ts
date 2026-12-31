import type { SessionQuestion } from '../../../../shared/contract.ts';
import { isApiError, sessionGeneration } from '../../api/client.ts';
import type { ItemValue } from './reducer.ts';

export interface SaveStatus {
  /** Questions whose latest change the server has not confirmed. */
  pending: number;
  /** At least one of them has failed and is not confirmed yet. */
  failed: boolean;
  /** Questions whose latest change the server refused. Repeating it will not help. */
  rejected: string[];
  /** The server no longer has this attempt. */
  gone: boolean;
}

export interface SaveQueueOptions {
  storageKey: string;
  /**
   * The signal aborts when this queue must stop sending. `keepalive` asks for a request that
   * outlives the page; a browser still sends such a request after an abort.
   */
  send: (questionId: string, value: ItemValue, signal: AbortSignal, keepalive?: boolean) => Promise<unknown>;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Back-off between retries, in ms; the last value repeats. */
  delays?: number[];
}

interface Entry {
  value: ItemValue;
  inFlight: boolean;
  failures: number;
  rejected: boolean;
  /** Refused only for want of a session: it goes once the same person has signed in again. */
  awaitingSignIn: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

/** Storage is outside our control: only a well-formed value is ever replayed. */
export function isItemValue(value: unknown): value is ItemValue {
  if (!isRecord(value) || typeof value.flagged !== 'boolean') return false;
  const { answer } = value;
  if (answer === null) return true;
  if (!isRecord(answer)) return false;
  if (answer.type === 'choice') return isStrings(answer.optionIds);
  if (answer.type === 'ordering') return isStrings(answer.order);
  if (answer.type === 'matching') return isRecord(answer.pairs) && Object.values(answer.pairs).every((v) => typeof v === 'string');
  return false;
}

/** The well-formed entries of anything that claims to be a set of unsaved changes. */
export function validValues(data: unknown): Record<string, ItemValue> {
  if (!isRecord(data)) return {};
  return Object.fromEntries(
    Object.entries(data).filter((entry): entry is [string, ItemValue] => isItemValue(entry[1])),
  );
}

export function readMirror(storageKey: string, storage?: SaveQueueOptions['storage']): Record<string, ItemValue> {
  try {
    const text = (storage ?? localStorage).getItem(storageKey);
    return text ? validValues(JSON.parse(text)) : {};
  } catch {
    return {};
  }
}

/** Whether a stored value can belong to this question: the server refuses anything else. */
export function fitsQuestion(value: ItemValue, question: SessionQuestion): boolean {
  const { answer } = value;
  if (!answer) return true;
  const known = (ids: string[]) => ids.every((id) => question.options.some((o) => o.id === id));
  if (question.type === 'matching') {
    return (
      answer.type === 'matching' &&
      Object.keys(answer.pairs).every((id) => question.prompts?.some((p) => p.id === id)) &&
      known(Object.values(answer.pairs))
    );
  }
  if (question.type === 'ordering') return answer.type === 'ordering' && known(answer.order);
  return answer.type === 'choice' && known(answer.optionIds);
}

/** Answers that mean "not now" rather than "never". */
const TRANSIENT = [401, 408, 425, 429];

/**
 * Optimistic saving. One request per question at a time and always the newest value, so an
 * older save can never overwrite a newer one. Unconfirmed values are mirrored to storage.
 */
export class SaveQueue {
  private entries = new Map<string, Entry>();
  private listeners = new Set<() => void>();
  private finishedListeners = new Set<() => void>();
  private readonly options: SaveQueueOptions;
  finished = false;
  gone = false;
  /** Another tab owns the attempt now: send nothing and leave the mirror to it. */
  private suspended = false;
  /** Suspended because another tab took the attempt, not merely because this one let go. */
  takenOver = false;
  private readonly inFlightAbort = new AbortController();
  /** What had not been confirmed when the server closed the attempt. */
  unsent: Record<string, ItemValue> = {};

  constructor(options: SaveQueueOptions) {
    this.options = options;
    for (const [questionId, value] of Object.entries(readMirror(options.storageKey, options.storage))) {
      this.entries.set(questionId, this.entry(value));
    }
  }

  private entry(value: ItemValue): Entry {
    return { value, inFlight: false, failures: 0, rejected: false, awaitingSignIn: false, timer: null };
  }

  private get storage() {
    return this.options.storage ?? localStorage;
  }

  private get halted() {
    return this.finished || this.gone || this.suspended;
  }

  private writeMirror() {
    if (this.suspended) return;
    try {
      if (!this.entries.size) this.storage.removeItem(this.options.storageKey);
      else this.storage.setItem(this.options.storageKey, JSON.stringify(this.pendingValues()));
    } catch {
      /* storage full or blocked: saving to the server still works */
    }
  }

  pendingValues(): Record<string, ItemValue> {
    return Object.fromEntries([...this.entries].map(([questionId, entry]) => [questionId, entry.value]));
  }

  get status(): SaveStatus {
    const entries = [...this.entries];
    return {
      pending: entries.length,
      failed: entries.some(([, entry]) => entry.failures > 0),
      rejected: entries.filter(([, entry]) => entry.rejected).map(([questionId]) => questionId),
      gone: this.gone,
    };
  }

  /**
   * A request is out, a retry is due, or a change is waiting for a sign-in: the queue must be
   * kept. Refused and never-sent changes only wait.
   */
  get sending(): boolean {
    return (
      !this.halted &&
      [...this.entries.values()].some((entry) => entry.inFlight || entry.timer !== null || entry.awaitingSignIn)
    );
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called when the server says the attempt is already finished. */
  onFinished(listener: () => void): () => void {
    this.finishedListeners.add(listener);
    if (this.finished) listener();
    return () => this.finishedListeners.delete(listener);
  }

  private emit() {
    for (const listener of [...this.listeners]) listener();
  }

  enqueue(questionId: string, value: ItemValue) {
    if (this.halted) return;
    const entry = this.entries.get(questionId);
    if (entry) {
      entry.value = value;
      entry.rejected = false;
    } else this.entries.set(questionId, this.entry(value));
    this.writeMirror();
    this.emit();
    // A scheduled retry is brought forward: the learner has just acted.
    void this.pump(questionId);
  }

  /** Send everything that is waiting now, including anything backing off. */
  retryNow() {
    for (const questionId of [...this.entries.keys()]) void this.pump(questionId);
  }

  /** Give up on these changes: the server keeps what it last accepted. */
  discard(questionIds: string[]) {
    for (const questionId of questionIds) {
      const entry = this.entries.get(questionId);
      if (entry?.timer) clearTimeout(entry.timer);
      this.entries.delete(questionId);
    }
    this.writeMirror();
    this.emit();
  }

  /** Drop restored changes that cannot belong to this attempt. */
  prune(questions: SessionQuestion[]) {
    const byId = new Map(questions.map((question) => [question.id, question]));
    const unfit = [...this.entries].filter(([questionId, entry]) => {
      const question = byId.get(questionId);
      return !question || !fitsQuestion(entry.value, question);
    });
    if (unfit.length) this.discard(unfit.map(([questionId]) => questionId));
  }

  private async pump(questionId: string): Promise<void> {
    const entry = this.entries.get(questionId);
    if (!entry || entry.inFlight || this.halted) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.inFlight = true;
    entry.awaitingSignIn = false;
    const sent = entry.value;
    const sentIn = sessionGeneration();
    try {
      await this.options.send(questionId, sent, this.inFlightAbort.signal);
    } catch (error) {
      entry.inFlight = false;
      if (this.entries.get(questionId) !== entry || this.halted) return;
      if (isApiError(error, 'ATTEMPT_FINISHED')) return this.finish();
      if (isApiError(error, 'NOT_FOUND') && error.status === 404) return this.vanish();
      entry.failures += 1;
      // Signed out: nothing is wrong with the change, and repeating it now would not help.
      if (isApiError(error, 'UNAUTHENTICATED')) {
        // Signed in again while this was on its way.
        if (sessionGeneration() !== sentIn) return this.pump(questionId);
        entry.awaitingSignIn = true;
        entry.rejected = false;
        this.emit();
        return;
      }
      // A rejected request (4xx) will not succeed by repeating it; wait for the learner.
      const rejected =
        isApiError(error) && error.status >= 400 && error.status < 500 && !TRANSIENT.includes(error.status);
      // A newer value has not been refused yet.
      if (rejected && entry.value !== sent) return this.pump(questionId);
      entry.rejected = rejected;
      if (!rejected) {
        const delays = this.options.delays ?? [1000, 2000, 4000, 8000, 15000];
        const delay = delays[Math.min(entry.failures, delays.length) - 1];
        entry.timer = setTimeout(() => void this.pump(questionId), delay);
      }
      this.emit();
      return;
    }
    entry.inFlight = false;
    if (this.entries.get(questionId) !== entry || this.suspended) return;
    entry.failures = 0;
    entry.rejected = false;
    if (entry.value === sent) {
      this.entries.delete(questionId);
      this.writeMirror();
      this.emit();
    } else {
      // Started before the news goes out, so the queue never looks idle in between.
      const next = this.pump(questionId);
      this.emit();
      await next;
    }
  }

  /** The page is going away, and its ordinary requests with it: send what is unconfirmed once more. */
  sendBeforeUnload() {
    if (this.halted) return;
    for (const [questionId, entry] of this.entries) {
      if (entry.rejected) continue;
      // No reply will be read: the change stays stored until a later visit confirms it.
      void this.options.send(questionId, entry.value, this.inFlightAbort.signal, true).catch(() => {});
    }
  }

  /**
   * Resolves true once everything is confirmed. Resolves false when that has not happened in
   * time, when nothing but refused changes is left, or when the caller aborts. With
   * `skipRejected`, refused changes do not count against the answer.
   */
  flush(timeoutMs = 8000, signal?: AbortSignal, skipRejected = false): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    if (!this.entries.size) return Promise.resolve(!this.halted);
    return new Promise((resolve) => {
      const done = (result: boolean) => {
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = () => done(false);
      const unsubscribe = this.subscribe(() => {
        if (this.halted) done(false);
        else if (!this.entries.size) done(true);
        else {
          // Nothing more will happen: what is left was refused, or waits for a sign-in.
          const left = [...this.entries.values()];
          if (left.every((entry) => !entry.inFlight && (entry.rejected || entry.awaitingSignIn))) {
            done(skipRejected && left.every((entry) => entry.rejected));
          }
        }
      });
      const timer = setTimeout(() => done(false), timeoutMs);
      signal?.addEventListener('abort', abort);
      this.retryNow();
    });
  }

  private stopTimers() {
    for (const entry of this.entries.values()) if (entry.timer) clearTimeout(entry.timer);
  }

  /**
   * The attempt is closed: screens using this queue move to the result. The mirror stays, for the
   * result screen to say what never arrived.
   */
  finish() {
    if (this.finished) return;
    this.finished = true;
    this.stopTimers();
    this.unsent = this.pendingValues();
    this.entries.clear();
    this.emit();
    for (const listener of [...this.finishedListeners]) listener();
  }

  private vanish() {
    this.gone = true;
    this.clear();
  }

  /** Stop sending, requests already out included. What they carried stays stored as unsent. */
  suspend(takenOver = false) {
    this.suspended = true;
    this.takenOver ||= takenOver;
    this.inFlightAbort.abort();
    this.stopTimers();
    this.emit();
  }

  /** Forget everything, including the mirror. Used once the attempt is over. */
  clear() {
    this.stopTimers();
    this.entries.clear();
    this.writeMirror();
    this.emit();
  }
}

export const mirrorKey = (attemptId: string) => `azp:unsaved:${attemptId}`;
export const positionKey = (attemptId: string) => `azp:pos:${attemptId}`;
const studyKey = (attemptId: string) => `azp:study:${attemptId}`;

/** For the screens that have not loaded the attempt, such as another tab, to call it what it is. */
export function rememberStudy(attemptId: string) {
  try {
    localStorage.setItem(studyKey(attemptId), '1');
  } catch {
    /* they then say "exam" */
  }
}

export function isStudy(attemptId: string): boolean {
  try {
    return localStorage.getItem(studyKey(attemptId)) !== null;
  } catch {
    return false;
  }
}

const queues = new Map<string, SaveQueue>();

window.addEventListener('pagehide', () => {
  for (const queue of queues.values()) queue.sendBeforeUnload();
});

/** One queue per attempt for the life of the page, so leaving and returning cannot race. */
export function queueFor(attemptId: string, send: SaveQueueOptions['send']): SaveQueue {
  let queue = queues.get(attemptId);
  if (!queue || queue.finished || queue.gone) {
    const unsent = queue?.unsent ?? {};
    queue = new SaveQueue({ storageKey: mirrorKey(attemptId), send });
    queue.unsent = unsent;
    queues.set(attemptId, queue);
  }
  return queue;
}

export const existingQueue = (attemptId: string): SaveQueue | undefined => queues.get(attemptId);

/** Stop this tab's queue without touching what it has stored. */
export function releaseQueue(attemptId: string, takenOver = false) {
  queues.get(attemptId)?.suspend(takenOver);
  queues.delete(attemptId);
}

/** Stop every queue of this tab without touching what is stored. */
export function releaseAllQueues() {
  for (const attemptId of [...queues.keys()]) releaseQueue(attemptId);
}

export function retryAllQueues() {
  for (const queue of queues.values()) queue.retryNow();
}

/** Clear everything this browser holds about an attempt. */
export function forgetAttempt(attemptId: string) {
  queues.get(attemptId)?.clear();
  queues.delete(attemptId);
  try {
    localStorage.removeItem(mirrorKey(attemptId));
    localStorage.removeItem(positionKey(attemptId));
    localStorage.removeItem(studyKey(attemptId));
  } catch {
    /* nothing to remove */
  }
}

/** Every attempt this browser holds something about. */
export function storedAttemptIds(): string[] {
  const ids = new Set(queues.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const match = /^azp:(?:unsaved|pos|study):(.+)$/.exec(localStorage.key(i) ?? '');
      if (match) ids.add(match[1]!);
    }
  } catch {
    /* storage blocked: only the queues are known */
  }
  return [...ids];
}

export function resetQueues() {
  for (const attemptId of [...queues.keys()]) forgetAttempt(attemptId);
}
