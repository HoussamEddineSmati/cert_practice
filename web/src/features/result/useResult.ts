import { useEffect } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { AttemptResult } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { currentUserId } from '../auth/account.ts';

export function useResult() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const passed = useLocation().state as { result?: AttemptResult; owner?: string | null } | null;
  // History entries outlive a sign-out: what one account was shown is not shown to the next.
  const known = passed?.result?.summary.id === id && passed.owner === currentUserId() ? passed.result : undefined;

  const state = useAsync((signal) => (known ? Promise.resolve(known) : api.result(id, signal)), id);
  const stillOpen = isApiError(state.error, 'ATTEMPT_IN_PROGRESS');

  useEffect(() => {
    if (stillOpen) navigate(`/exam/${encodeURIComponent(id)}`, { replace: true });
  }, [stillOpen, id, navigate]);

  const data = state.data?.summary.id === id ? state.data : undefined;
  return { ...state, id, data, loading: state.loading || stillOpen };
}
