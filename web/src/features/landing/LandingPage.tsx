import { Link } from 'react-router-dom';
import type { CertificationSummary } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Icon } from '../../components/Icon.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { CERT_PREFIX, plural, shortTitle } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { LEVELS } from '../catalog/CatalogPage.tsx';
import { ExamIllustration } from './ExamIllustration.tsx';
import { Features } from './Features.tsx';

const examPath = (c: CertificationSummary) => `/certifications/${encodeURIComponent(c.examCode)}`;

export function LandingPage() {
  useTitle('', { path: '/' });
  const { user } = useAuth();
  const { data, error, loading, reload } = useAsync(api.certifications, 'certifications');
  const ready = data?.filter((c) => c.eligibleQuestions > 0) ?? [];
  const questions = ready.reduce((sum, c) => sum + c.eligibleQuestions, 0);
  // Only what the server says: no number is shown until it has one.
  const bank = data
    ? questions
      ? `${plural(questions, 'question')} ready to practice`
      : 'No practice questions yet'
    : loading
      ? 'Counting practice questions'
      : 'Question count unavailable';

  return (
    <div className="landing">
      <section className="hero" aria-labelledby="hero-title">
        <div className="hero-copy">
          <p className="hero-badge frost">
            <Icon name="sparkle" size={16} />
            Weighted like the official exams
          </p>
          <h1 id="hero-title">Practice Smarter. Pass Your Certification on Day One.</h1>
          <p className="hero-lede">
            Simulate real exam conditions, study with in-depth explanations, and track your readiness domain by domain.
            Built for Microsoft Azure certifications.
          </p>
          <div className="hero-actions">
            <Link to={user ? '/certifications' : '/sample'} className="button button-primary button-large">
              Start Free Practice Test
              <Icon name="arrow" size={20} />
            </Link>
            <Link to="/certifications" className="button button-large">
              Explore Exams
            </Link>
          </div>
          <ul className="hero-facts">
            <li>
              <Icon name="star" size={17} />
              {bank}
            </li>
            <li>Explanations with official references</li>
          </ul>
          {/* Holds its line while loading, so the chips arriving move nothing. */}
          <ul className="hero-chips" aria-label="Exams with practice questions">
            {ready.map((c) => (
              <li key={c.examCode}>
                <Link to={examPath(c)} className="frost" title={c.title}>
                  {c.examCode}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <ExamIllustration />
      </section>

      <Features />

      <section id="practice-tests" tabIndex={-1} className="landing-section ready" aria-labelledby="ready-title">
        <h2 id="ready-title">Ready to sit now</h2>
        {!data && loading && <Skeleton rows={2} label="Loading certifications" />}
        {!data && !loading && <ErrorState error={error} onRetry={reload} />}
        {data && !data.length && <EmptyState title="The catalog is empty">Load certifications on the practice server.</EmptyState>}
        {data && data.length > 0 && !ready.length && (
          <EmptyState title="No practice tests yet" action={<Link to="/certifications">See the exams and their skills</Link>}>
            No exam has a question bank at the moment.
          </EmptyState>
        )}
        {LEVELS.map((level) => {
          const exams = ready.filter((c) => c.level === level);
          if (!exams.length) return null;
          return (
            <div key={level}>
              <h3 className="ready-level">{level}</h3>
              <ul>
                {exams.map((c) => (
                  <li key={c.examCode}>
                    <Link to={examPath(c)}>
                      <span className="code">{c.examCode}</span>
                      <span className="ready-name">
                        {c.title.startsWith(CERT_PREFIX) && <span className="sr-only">{CERT_PREFIX}</span>}
                        {shortTitle(c.title)}
                      </span>
                      <span className="ready-count">{plural(c.eligibleQuestions, 'question')}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>

      <section className="landing-section" aria-labelledby="scoring-title">
        <div className="scoring">
          <h2 id="scoring-title">70% is our line. 700 is Microsoft’s.</h2>
          <dl>
            <div>
              <dt>70%</dt>
              <dd>You score one point per fully correct question.</dd>
            </div>
            <div>
              <dt>700</dt>
              <dd>Microsoft uses a scaled score, so the two numbers are not the same thing.</dd>
            </div>
          </dl>
        </div>
      </section>
    </div>
  );
}
