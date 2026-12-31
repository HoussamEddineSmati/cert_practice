import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router-dom';
import type { CertificationSummary, Level } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Segmented } from '../../components/Segmented.tsx';
import { CertName } from '../../components/CertName.tsx';
import { Icon } from '../../components/Icon.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { WeightBar } from '../../components/WeightBar.tsx';
import { firstSentence, formatDate, plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { INDEPENDENT, useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { samplePath } from '../sample/paths.ts';

export const LEVELS: Level[] = ['Fundamentals', 'Associate', 'Expert', 'Specialty'];

export function filterCertifications(list: CertificationSummary[], search: string, level: string) {
  const needle = search.trim().toLowerCase();
  return list.filter(
    (c) =>
      (!level || c.level === level) &&
      (!needle ||
        [c.examCode, c.title, c.examTitle, c.description].some((text) => text.toLowerCase().includes(needle))),
  );
}

export function CatalogPage() {
  useTitle('Exams Library', {
    description: `Browse Microsoft Azure certifications and their practice exams. ${INDEPENDENT}`,
    path: '/certifications',
  });
  const { user } = useAuth();
  const { data, error, loading, reload } = useAsync(api.certifications, 'certifications');
  const [params, setParams] = useSearchParams();
  const level = LEVELS.find((l) => l === params.get('level')) ?? '';

  // The box keeps its own text and the address follows. The router applies an address a moment late,
  // so a box that read it back would throw the caret to the end while someone edits the middle.
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const { key } = useLocation();
  const arrived = useNavigationType() !== 'REPLACE';
  useEffect(() => {
    // Back, forward or a link: not a change made here, so the address is the news.
    if (arrived) setSearch(params.get('q') ?? '');
  }, [key]);

  const show = (q: string, nextLevel: string) => {
    setSearch(q);
    const next = new URLSearchParams(params);
    for (const [name, value] of [['q', q], ['level', nextLevel]] as const) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setParams(next, { replace: true });
  };

  const shown = data ? filterCertifications(data, search, level) : [];

  return (
    <div className="page catalog">
      <header className="page-head">
        <h1>Exams Library</h1>
        <p>Pick an exam. Weights show how Microsoft divides each one.</p>
      </header>

      <form className="filters" role="search" onSubmit={(event) => event.preventDefault()}>
        <label className="field">
          <span>Search</span>
          <input
            type="search"
            name="q"
            value={search}
            placeholder="AI-901"
            autoComplete="off"
            onChange={(event) => show(event.target.value, level)}
          />
        </label>
        <div className="field">
          <span id="level-label">Level</span>
          <Segmented aria-labelledby="level-label">
            {(['', ...LEVELS] as const).map((value) => (
              <button key={value || 'all'} type="button" aria-pressed={level === value} onClick={() => show(search, value)}>
                {value || 'All'}
              </button>
            ))}
          </Segmented>
        </div>
      </form>

      {!data && loading && <Skeleton rows={6} label="Loading certifications" className="skeleton-cards" />}
      {!data && !loading && <ErrorState error={error} onRetry={reload} />}
      {data && (
        <>
          <p className="sr-only" role="status">
            {plural(shown.length, 'certification')} shown
          </p>
          {shown.length === 0 &&
            (data.length === 0 ? (
              <EmptyState title="The catalog is empty">No certification has been loaded on the practice server yet.</EmptyState>
            ) : (
              <EmptyState
                title="No certification matches"
                action={
                  <button type="button" className="button" onClick={() => show('', '')}>
                    Clear filters
                  </button>
                }
              >
                Try an exam code or part of a name.
              </EmptyState>
            ))}
          {LEVELS.map((group) => {
            const items = shown.filter((c) => c.level === group);
            if (!items.length) return null;
            return (
              <section key={group} className="level" aria-labelledby={`level-${group}`}>
                <h2 id={`level-${group}`}>{group}</h2>
                <ul className="cert-list">
                  {items.map((certification) => (
                    <CertificationCard key={certification.examCode} certification={certification} sample={!user} />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}

export function ChangeNotices({ certification, brief = false }: {
  certification: Pick<CertificationSummary, 'status' | 'retirementDate' | 'upcomingChange'>;
  /** On a library card: what changes and when. The exam's own page has the whole notice. */
  brief?: boolean;
}) {
  const retiring = certification.status === 'retiring' || certification.retirementDate;
  if (!retiring && !certification.upcomingChange) return null;
  return (
    <ul className="changes">
      {retiring && (
        <li>
          <Icon name="alert" size={16} />
          {certification.retirementDate ? `Retires on ${formatDate(certification.retirementDate)}` : 'Scheduled for retirement'}
        </li>
      )}
      {certification.upcomingChange && (
        <li>
          <Icon name="alert" size={16} />
          {brief ? firstSentence(certification.upcomingChange) : certification.upcomingChange}
        </li>
      )}
    </ul>
  );
}

function CertificationCard({ certification: c, sample }: { certification: CertificationSummary; sample: boolean }) {
  const ready = c.eligibleQuestions > 0;
  const path = `/certifications/${encodeURIComponent(c.examCode)}`;
  return (
    <li className={`cert card${ready ? '' : ' is-empty'}`}>
      <div className="cert-main">
        <p className="code">{c.examCode}</p>
        <h3>
          <Link to={path}>
            <CertName title={c.title} />
          </Link>
        </h3>
        <p className="cert-description">{c.description}</p>
        <ChangeNotices certification={c} brief />
        <dl className="cert-facts">
          <div>
            <dt>Official duration</dt>
            {/* Where the figure comes from is said on the exam's own page. */}
            <dd>{c.durationMinutes} minutes</dd>
          </div>
          <div>
            <dt>Practice bank</dt>
            <dd>{ready ? plural(c.eligibleQuestions, 'question') : 'No questions yet'}</dd>
          </div>
        </dl>
      </div>
      <div className="cert-side">
        <WeightBar domains={c.domains} legend />
        <div className="cert-actions">
          {ready ? (
            <Link to={path} className="button">
              Set up practice
              <span className="sr-only"> for {c.examCode}</span>
            </Link>
          ) : (
            // Still a link: the certification page has the facts and skills to study from.
            <Link to={path} className="link-alone cert-soon" aria-label={`Coming soon: ${c.examCode}, view skills measured`}>
              Coming soon
            </Link>
          )}
          {sample && c.sampleQuestions > 0 && (
            <Link to={samplePath(c.examCode)} className="sample-link">
              Try {plural(c.sampleQuestions, 'free question')}
              <span className="sr-only"> for {c.examCode}</span>
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}
