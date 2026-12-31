import { Link, Navigate } from 'react-router-dom';
import { api } from '../../api/index.ts';
import { CertName } from '../../components/CertName.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { INDEPENDENT, useTitle } from '../../lib/useTitle.ts';
import { samplePath } from './paths.ts';

export function SampleIndexPage() {
  const { data, error, loading, reload } = useAsync(api.certifications, 'certifications');
  const offered = data?.filter((c) => c.sampleQuestions > 0) ?? [];
  useTitle('Free sample questions', {
    description: `Try free Microsoft Azure certification sample questions with answers and explanations, without an account. ${INDEPENDENT}`,
    path: offered.length ? '/sample' : undefined,
  });

  // Nothing to choose between.
  if (offered.length === 1) return <Navigate to={samplePath(offered[0]!.examCode)} replace />;

  return (
    <div className="page sample">
      <header className="page-head">
        <h1>Free sample questions</h1>
        <p>Try a few questions before you sign up. No account, no timer, and nothing is saved.</p>
      </header>
      {!data && loading && <Skeleton label="Loading sample questions" />}
      {!data && !loading && <ErrorState error={error} onRetry={reload} />}
      {data && !offered.length && (
        <EmptyState
          title="No free sample yet"
          action={
            <Link to="/certifications" className="button button-primary">
              Browse exams
            </Link>
          }
        >
          There are no sample questions to try at the moment.
        </EmptyState>
      )}
      {offered.length > 0 && (
        <ul className="sample-list">
          {offered.map((c) => (
            <li key={c.examCode} className="card sample-card">
              <p className="code">{c.examCode}</p>
              <h2>
                <CertName title={c.title} />
              </h2>
              <Link to={samplePath(c.examCode)} className="button">
                Try {plural(c.sampleQuestions, 'free question')}
                <span className="sr-only"> for {c.examCode}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
