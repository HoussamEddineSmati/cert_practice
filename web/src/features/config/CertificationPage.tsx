import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { CertificationDetail } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { CertName } from '../../components/CertName.tsx';
import { Icon } from '../../components/Icon.tsx';
import { EmptyState, ErrorState, Skeleton } from '../../components/States.tsx';
import { WeightBar } from '../../components/WeightBar.tsx';
import { formatDate, formatWeight, plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { INDEPENDENT, useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { ChangeNotices } from '../catalog/CatalogPage.tsx';
import { ConfigForm } from './ConfigForm.tsx';
import { poolCount } from './configModel.ts';
import { Invitation } from './Invitation.tsx';

function describe({ examCode, title, eligibleQuestions }: CertificationDetail): string {
  const offer = eligibleQuestions
    ? `Practise with ${plural(eligibleQuestions, 'practice question')}, with explanations.`
    : 'Exam domains and weights. There are no practice questions yet.';
  return `${examCode}, ${title}. ${offer} ${INDEPENDENT}`;
}

export function CertificationPage() {
  const { code = '' } = useParams();
  const [params] = useSearchParams();
  // Exam codes are upper case; an address typed in lower case means the same exam.
  const examCode = code.toUpperCase();
  const { data, error, loading, reload } = useAsync((signal) => api.certification(examCode, signal), examCode);
  const detail = data?.examCode.toUpperCase() === examCode ? data : undefined;
  const missing = !detail && !loading && isApiError(error, 'NOT_FOUND');
  useTitle(missing ? 'Page not found' : `${examCode} practice exam`, {
    description: detail && describe(detail),
    path: missing ? undefined : `/certifications/${encodeURIComponent(examCode)}`,
  });

  if (!detail) {
    return (
      <div className="page">
        {loading ? (
          <Skeleton label="Loading certification" />
        ) : isApiError(error, 'NOT_FOUND') ? (
          <EmptyState
            title="No such certification"
            action={
              <Link to="/certifications" className="button button-primary">
                Browse exams
              </Link>
            }
          >
            There is no exam with the code {code} in the catalog.
          </EmptyState>
        ) : (
          <ErrorState error={error} onRetry={reload} />
        )}
      </div>
    );
  }

  // A different preset in the URL starts the form again.
  return <Detail key={`${detail.examCode}?${params}`} detail={detail} />;
}

function Detail({ detail }: { detail: CertificationDetail }) {
  const { user } = useAuth();
  return (
    <div className="page certification">
      <div className="certification-grid">
        <header className="page-head">
          <p className="breadcrumb">
            <Link to="/certifications">Exams Library</Link>
          </p>
          <h1>
            <CertName title={detail.title} />
          </h1>
          <p>
            <span className="code">{detail.examCode}</span> {detail.examTitle}. {detail.level} level.
          </p>
          <p className="lede">{detail.description}</p>
          <ChangeNotices certification={detail} />
        </header>

        <section className="official" aria-labelledby="official-title">
          <h2 id="official-title">Microsoft’s exam</h2>
          <dl className="official-facts">
            <div>
              <dt>Duration</dt>
              <dd>
                {detail.durationMinutes} minutes
                <span className="fact-note">
                  {detail.durationSource === 'certification-page'
                    ? 'From the certification page'
                    : 'From Microsoft’s exam-type table'}
                </span>
              </dd>
            </div>
            <div>
              <dt>Pass mark</dt>
              <dd>700, on a scaled range up to 1000</dd>
            </div>
            <div>
              <dt>Length</dt>
              <dd>Microsoft says most exams contain 40 to 60 questions</dd>
            </div>
            {detail.prerequisites && (
              <div>
                <dt>Prerequisites</dt>
                <dd>{detail.prerequisites}</dd>
              </div>
            )}
            {detail.skillsMeasuredAsOf && (
              <div>
                <dt>Objectives dated</dt>
                <dd>{formatDate(detail.skillsMeasuredAsOf)}</dd>
              </div>
            )}
            <div>
              <dt>Last checked</dt>
              <dd>{formatDate(detail.lastVerified)}</dd>
            </div>
          </dl>
          <ul className="official-links">
            <li>
              <a href={detail.certificationUrl} target="_blank" rel="noreferrer">
                Certification page on Microsoft Learn
                <Icon name="external" size={14} />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </li>
            <li>
              <a href={detail.studyGuideUrl} target="_blank" rel="noreferrer">
                Official study guide
                <Icon name="external" size={14} />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </li>
          </ul>
        </section>

        <div className="practice">
          {user ? (
            <>
              <ConfigForm detail={detail} />
              {detail.eligibleQuestions > 0 && (
                <p className="plan-link">
                  <Link to={`/plans/${encodeURIComponent(detail.examCode)}`} className="link-alone">
                    Plan your study: exam date and daily goal
                  </Link>
                </p>
              )}
            </>
          ) : (
            <Invitation detail={detail} />
          )}
        </div>

        <section className="skills" aria-labelledby="skills-title">
          <h2 id="skills-title">Skills measured</h2>
          <WeightBar domains={detail.domains} size="large" />
          {detail.domains.map((domain, index) => (
            <section key={domain.id} className="skill-domain">
              <h3>
                <span className={`swatch band-${index % 6}`} aria-hidden="true" />
                <span>{domain.name}</span>
                <span className="weights-value">{formatWeight(domain)}</span>
              </h3>
              {/* Signed in, these counts are in the practice form. */}
              {!user && detail.eligibleQuestions > 0 && (
                <p className="fine skill-count">
                  {plural(poolCount(detail.pool, domain.objectives.map((o) => o.id), []), 'practice question')}
                </p>
              )}
              {domain.objectives.map((objective) => (
                <details key={objective.id}>
                  <summary>
                    {objective.name}
                    {!user && detail.eligibleQuestions > 0 && (
                      <span className="fine"> ({plural(poolCount(detail.pool, [objective.id], []), 'question')})</span>
                    )}
                  </summary>
                  <ul>
                    {objective.skills.map((skill) => (
                      <li key={skill}>{skill}</li>
                    ))}
                  </ul>
                </details>
              ))}
            </section>
          ))}
        </section>
      </div>
    </div>
  );
}
