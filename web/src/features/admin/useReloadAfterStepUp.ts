import { useEffect } from 'react';
import { isApiError } from '../../api/client.ts';
import type { AsyncState } from '../../lib/useAsync.ts';
import { useAuth } from '../auth/AuthProvider.tsx';

/** What was refused for want of a code is loaded again once the code is in. */
export function useReloadAfterStepUp({ error, reload }: AsyncState<unknown>): void {
  const confirmed = useAuth().user?.twoFactor.confirmed;
  useEffect(() => {
    if (confirmed && isApiError(error, 'TWO_FACTOR_REQUIRED')) reload();
    // Only when the confirmation changes: a fresh refusal waits for its own code.
  }, [confirmed]);
}
