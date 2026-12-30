import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clockOffset, crossedThreshold, remainingMs, useCountdown } from '../features/exam/countdown.ts';
import { formatClock } from '../lib/format.ts';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('countdown', () => {
  it('corrects for a device clock that disagrees with the server', () => {
    // The server is two minutes ahead of this device.
    const offset = clockOffset(at(NOW + 120_000), NOW);
    expect(remainingMs(at(NOW + 600_000), offset, NOW)).toBe(480_000);
    expect(remainingMs(at(NOW), offset, NOW)).toBe(0);
  });

  it('formats as minutes and hours', () => {
    expect(formatClock(249_000)).toBe('04:09');
    expect(formatClock(3_909_000)).toBe('1:05:09');
  });

  it('announces only the thresholds crossed, the most urgent first', () => {
    expect(crossedThreshold(601_000, 600_000)).toBe(10);
    expect(crossedThreshold(600_000, 599_000)).toBeNull();
    expect(crossedThreshold(900_000, 30_000)).toBe(1);
    expect(crossedThreshold(90_000, 0)).toBeNull();
  });

  it('follows the deadline after the tab has slept, without counting down', () => {
    const { result } = renderHook(() => useCountdown(at(NOW + 1_200_000), 0));
    expect(result.current.remaining).toBe(1_200_000);
    // The machine sleeps: time jumps, no interval ran.
    act(() => {
      vi.setSystemTime(NOW + 1_150_000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current.remaining).toBe(50_000);
    expect(result.current.announcement).toBe('1 minute remaining.');
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.remaining).toBe(0);
  });

  it('has no time when the attempt is untimed', () => {
    const { result } = renderHook(() => useCountdown(null, 0));
    expect(result.current.remaining).toBeNull();
  });
});
