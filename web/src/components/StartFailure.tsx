import { Link } from 'react-router-dom';
import { blockedByUnfinished, limitMessage } from '../lib/limits.ts';
import { errorMessage, Notice } from './States.tsx';

/** Why an exam was not started or retaken. Mounted afresh for each refusal, so it is read out each time. */
export function StartFailure({ failure }: { failure: unknown }) {
  if (failure === undefined) return null;
  return (
    <div role="alert">
      <Notice tone="error">
        {limitMessage(failure) ?? errorMessage(failure)}
        {blockedByUnfinished(failure) && (
          <>
            {' '}
            You can finish or discard them on <Link to="/dashboard">your dashboard</Link>.
          </>
        )}
      </Notice>
    </div>
  );
}
