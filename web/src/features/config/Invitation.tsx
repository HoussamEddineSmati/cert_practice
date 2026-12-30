import { Link } from 'react-router-dom';
import type { CertificationDetail } from '../../../../shared/contract.ts';
import { Notice } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { authPath } from '../auth/paths.ts';
import { samplePath } from '../sample/paths.ts';

/** What a signed-out visitor finds where the practice form is for someone with an account. */
export function Invitation({ detail }: { detail: CertificationDetail }) {
  const { expired } = useAuth();
  const { examCode, eligibleQuestions, sampleQuestions } = detail;
  const next = `/certifications/${encodeURIComponent(examCode)}`;
  const sample = sampleQuestions > 0 && (
    <p>
      <Link to={samplePath(examCode)}>Try {plural(sampleQuestions, 'free question')}</Link>
      <span className="fine">, no account needed.</span>
    </p>
  );

  return (
    <section className="invitation card" aria-labelledby="invitation-title">
      {expired && (
        <div role="status">
          <Notice tone="warning">Your session ended. Sign in again to set up practice.</Notice>
        </div>
      )}
      {eligibleQuestions > 0 ? (
        <>
          <h2 id="invitation-title">Practice {examCode}</h2>
          <p>{plural(eligibleQuestions, 'practice question')}, with explanations and official references.</p>
          <p className="fine">An account is free. It keeps your attempts, scores and weak areas.</p>
          <div className="invitation-actions">
            <Link to={authPath('/signup', next)} className="button button-primary button-large">
              Create a free account
            </Link>
            <Link to={authPath('/login', next)} className="button button-large">
              Sign in
            </Link>
          </div>
          {sample}
        </>
      ) : (
        <>
          <h2 id="invitation-title">No practice questions yet</h2>
          <p>
            There are no {examCode} practice questions yet. The facts and skills on this page are there to study from.
          </p>
          {sample}
          <p>
            <Link to="/certifications">Browse the other exams</Link>
          </p>
        </>
      )}
    </section>
  );
}
