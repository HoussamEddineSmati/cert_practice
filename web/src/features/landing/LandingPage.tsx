import { Link } from 'react-router-dom';
import type { CertificationSummary } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { WeightBar } from '../../components/WeightBar.tsx';
import { plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';

/** The exam with the most questions leads; it is the one that can be practised best. */
const featuredOf = (list: CertificationSummary[]) =>
  [...list].sort((a, b) => b.eligibleQuestions - a.eligibleQuestions)[0];

export function LandingPage() {
  useTitle('');
  const { data, error, loading, reload } = useAsync(api.certifications, 'certifications');
  const featured = data ? featuredOf(data) : undefined;
  const ready = data?.filter((c) => c.eligibleQuestions > 0) ?? [];

  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-inner">
          <div className="hero-copy">
            <h1>Practise to the exam blueprint.</h1>
            <p>Timed Azure mock exams, weighted the way Microsoft weights them.</p>
            <Link to="/certifications" className="button button-primary button-large">
              Choose a certification
            </Link>
          </div>

          <div className="hero-blueprint">
            {featured && (
              <>
                <div className="hero-bands" aria-hidden="true">
                  {featured.domains.map((domain, index) => (
                    <span
                      key={domain.id}
                      className={`band-${index % 6}`}
                      style={{ flexGrow: (domain.weightMin + domain.weightMax) / 2 }}
                    />
                  ))}
                </div>
                <div className="hero-card glass glass-text" data-refract="1">
                  <p className="code">{featured.examCode}</p>
                  <h2>{featured.title}</h2>
                  <WeightBar domains={featured.domains} legend />
                  <p className="fine">
                    {featured.eligibleQuestions > 0
                      ? `${plural(featured.eligibleQuestions, 'question')} ready, ${featured.durationMinutes} minutes official duration.`
                      : 'No question bank yet.'}
                  </p>
                </div>
              </>
            )}
            {!data && loading && <Skeleton rows={2} label="Loading certifications" />}
            {!data && !loading && <ErrorState error={error} onRetry={reload} />}
            {data && !featured && <EmptyState title="The catalog is empty">Load certifications on the practice server.</EmptyState>}
          </div>
        </div>
      </section>

      {ready.length > 0 && (
        <section className="landing-section ready" aria-labelledby="ready-title">
          <h2 id="ready-title">Ready to sit now</h2>
          <ul>
            {ready.map((c) => (
              <li key={c.examCode}>
                <span className="code">{c.examCode}</span>
                <Link to={`/certifications/${encodeURIComponent(c.examCode)}`}>{c.title}</Link>
                <WeightBar domains={c.domains} />
                <span className="ready-count">{plural(c.eligibleQuestions, 'question')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="landing-section room" aria-labelledby="room-title">
        <h2 id="room-title">An exam room, not a quiz</h2>
        <dl>
          <div>
            <dt>The clock is real</dt>
            <dd>A timed exam keeps counting if you close the page.</dd>
          </div>
          <div>
            <dt>Mark and come back</dt>
            <dd>Flag any question and check the list before submitting.</dd>
          </div>
          <div>
            <dt>Answers after, not during</dt>
            <dd>Explanations and documentation links open once you submit.</dd>
          </div>
        </dl>
      </section>

      <section className="landing-section scoring" aria-labelledby="scoring-title">
        <h2 id="scoring-title">70% is our line. 700 is Microsoft’s.</h2>
        <p>
          You score one point per fully correct question. Microsoft uses a scaled score, so the two numbers are not the
          same thing.
        </p>
      </section>
    </div>
  );
}
