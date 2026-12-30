import { useEffect, useRef, useState } from 'react';

export const ANNOUNCE_MINUTES = [10, 5, 1] as const;

/** Milliseconds the server's clock is ahead of this device's. */
export function clockOffset(serverNow: string, receivedAt: number): number {
  return Date.parse(serverNow) - receivedAt;
}

export function remainingMs(deadlineAt: string, offset: number, now = Date.now()): number {
  return Math.max(0, Date.parse(deadlineAt) - (now + offset));
}

/**
 * The warning to speak when time moves from `previous` to `next`. After a sleep several
 * thresholds may be crossed at once; only the most urgent is announced.
 */
export function crossedThreshold(previous: number, next: number): number | null {
  if (next <= 0) return null;
  const crossed = ANNOUNCE_MINUTES.filter((m) => previous > m * 60_000 && next <= m * 60_000);
  return crossed.length ? Math.min(...crossed) : null;
}

/**
 * Time left, always derived from the deadline and never counted down, so a sleeping tab or a
 * throttled timer cannot drift. Null when the attempt is untimed.
 */
export function useCountdown(deadlineAt: string | null, offset: number) {
  const [remaining, setRemaining] = useState<number | null>(() =>
    deadlineAt ? remainingMs(deadlineAt, offset) : null,
  );
  const [announcement, setAnnouncement] = useState('');
  const previous = useRef(remaining ?? Infinity);

  useEffect(() => {
    if (!deadlineAt) {
      setRemaining(null);
      return;
    }
    previous.current = remainingMs(deadlineAt, offset);
    const tick = () => {
      const next = remainingMs(deadlineAt, offset);
      const minutes = crossedThreshold(previous.current, next);
      if (minutes !== null) setAnnouncement(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'} remaining.`);
      previous.current = next;
      setRemaining(next);
    };
    tick();
    const interval = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [deadlineAt, offset]);

  return { remaining, announcement };
}
