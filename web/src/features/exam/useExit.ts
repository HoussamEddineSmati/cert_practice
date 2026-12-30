import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { SaveQueue } from './saveQueue.ts';

export type ExitPhase = 'idle' | 'saving' | 'unsaved';

/** Save and exit: waits for pending saves, and stays put if the learner changes their mind. */
export function useExit(queue: SaveQueue) {
  const navigate = useNavigate();
  const [phase, setPhase] = useState<ExitPhase>('idle');
  const waiting = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    waiting.current?.abort();
    waiting.current = null;
    setPhase('idle');
  }, []);

  const exit = async () => {
    waiting.current?.abort();
    const controller = new AbortController();
    waiting.current = controller;
    setPhase('saving');
    const saved = await queue.flush(5000, controller.signal);
    if (controller.signal.aborted) return;
    if (saved) navigate('/dashboard');
    else setPhase('unsaved');
  };

  useEffect(() => () => waiting.current?.abort(), []);

  return { phase, exit: () => void exit(), cancel, leaveAnyway: () => navigate('/dashboard') };
}
