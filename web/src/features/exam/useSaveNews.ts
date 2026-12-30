import { useEffect, useRef, useState } from 'react';
import type { SaveStatus } from './saveQueue.ts';

const FAILED = 'Not all changes are saved on the server.';

/** What is worth saying about saving: a failure and the recovery from it, never each save. */
export function useSaveNews(status: SaveStatus, detail: string): string {
  const [recovered, setRecovered] = useState(false);
  const failedBefore = useRef(false);

  useEffect(() => {
    if (status.failed) {
      failedBefore.current = true;
      setRecovered(false);
    } else if (failedBefore.current && !status.pending) {
      failedBefore.current = false;
      setRecovered(true);
    }
  }, [status.failed, status.pending]);

  if (status.failed) return detail || FAILED;
  return recovered ? 'All changes are saved.' : '';
}
