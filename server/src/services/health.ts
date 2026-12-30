/** Whether the database answers, asked at most every few seconds however many want to know. */
import type { Clock } from '../domain/timer.js';

export interface HealthTiming {
  timeoutMs: number;
  cacheMs: number;
}

const TIMING: HealthTiming = { timeoutMs: 3000, cacheMs: 5000 };

export function healthCheck(probe: () => Promise<unknown>, clock: Clock, timing: Partial<HealthTiming> = {}) {
  const { timeoutMs, cacheMs } = { ...TIMING, ...timing };
  let last: { ok: boolean; at: number } | undefined;
  let checking: Promise<boolean> | undefined;
  /** A query that has not come back is waited for again, never joined by a second one. */
  let query: Promise<boolean> | undefined;

  async function check(): Promise<boolean> {
    query ??= Promise.resolve()
      .then(probe)
      .then(
        () => true,
        () => false,
      )
      .finally(() => (query = undefined));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(resolve, timeoutMs, false)));
    const ok = await Promise.race([query, late]);
    clearTimeout(timer);
    last = { ok, at: clock().getTime() };
    checking = undefined;
    return ok;
  }

  return (): Promise<boolean> => {
    if (last && clock().getTime() - last.at < cacheMs) return Promise.resolve(last.ok);
    return (checking ??= check());
  };
}
