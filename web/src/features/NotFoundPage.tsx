import { Link } from 'react-router-dom';
import { useTitle } from '../lib/useTitle.ts';

export function NotFoundPage() {
  useTitle('Page not found');
  return (
    <div className="page">
      <div className="state">
        <h1>Page not found</h1>
        <p>There is nothing at this address.</p>
        <Link to="/certifications" className="button button-primary">
          Browse certifications
        </Link>
      </div>
    </div>
  );
}
