import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/States.tsx';

export function AttemptGone({ study }: { study?: boolean }) {
  return (
    <main className="exam-loading">
      <div role="alert">
        <EmptyState
          title={study ? 'This study session no longer exists' : 'This exam no longer exists'}
          action={
            <Link to="/dashboard" className="button button-primary">
              Go to the dashboard
            </Link>
          }
        >
          It was discarded or your progress was reset, so nothing more can be saved or {study ? 'finished' : 'submitted'}.
        </EmptyState>
      </div>
    </main>
  );
}
