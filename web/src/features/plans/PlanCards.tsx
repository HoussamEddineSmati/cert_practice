/** The dashboard's view of the study plans: today, this week and the way into studying. */
import { Link } from 'react-router-dom';
import type { StudyPlanView } from '../../../../shared/contract.ts';
import { Icon } from '../../components/Icon.tsx';
import { ErrorState, Skeleton } from '../../components/States.tsx';
import type { AsyncState } from '../../lib/useAsync.ts';
import { dateIn, dayText, daysLeftText, todayText, WEEKDAYS } from './planModel.ts';

/** `primary`: whether the first plan holds the page's one primary button. */
export function PlanCards({ plans, primary = false }: { plans: AsyncState<StudyPlanView[]>; primary?: boolean }) {
  const { data, error, loading, reload } = plans;
  return (
    <section aria-labelledby="plans-title">
      <h2 id="plans-title">Study plan</h2>
      {data ? (
        data.length ? (
          <ul className="progress-list">
            {data.map((plan, index) => (
              <PlanCard key={plan.examCode} plan={plan} primary={primary && !index} />
            ))}
          </ul>
        ) : (
          <p className="quiet">
            No study plan yet. Open a <Link to="/certifications">certification</Link> to set your exam date and a daily
            goal.
          </p>
        )
      ) : loading ? (
        <Skeleton rows={1} label="Loading your study plan" />
      ) : (
        <ErrorState error={error} onRetry={reload} title="Your study plan could not be loaded" />
      )}
    </section>
  );
}

function PlanCard({ plan, primary }: { plan: StudyPlanView; primary: boolean }) {
  const { examCode, title, today, week } = plan;
  const past = plan.daysLeft < 0;
  const editor = `/plans/${encodeURIComponent(examCode)}`;
  const now = dateIn(plan.timeZone);
  const action = `button${primary ? ' button-primary' : ''}`;

  return (
    <li className="card plan-card">
      <p className="code">{examCode}</p>
      <h3>{title}</h3>
      {past ? (
        <>
          <p>{daysLeftText(plan.daysLeft)} Choose a new date to carry on.</p>
          <div className="actions">
            <Link to={editor} className={action}>
              Choose a new date
              <span className="sr-only"> for {examCode}</span>
            </Link>
          </div>
        </>
      ) : (
        <>
          <p>
            <strong>{todayText(plan)}</strong>
          </p>
          <progress max={today.goal} value={Math.min(today.done, today.goal)} aria-label={`${examCode}: today’s goal`} />
          <ol className="week" aria-label={`${examCode}: this week`}>
            {week.map((day, index) => (
              <li
                key={day.date}
                className={`${day.planned ? 'is-planned' : ''}${day.done >= today.goal ? ' is-done' : ''}`}
                aria-current={day.date === now ? 'date' : undefined}
              >
                <span aria-hidden="true">{WEEKDAYS[index]!.slice(0, 2)}</span>
                <span className="week-done" aria-hidden="true">
                  {day.done >= today.goal ? <Icon name="check" size={14} /> : day.done || (day.planned ? '0' : '-')}
                </span>
                <span className="sr-only">
                  {WEEKDAYS[index]}: {dayText(day, today.goal)}
                </span>
              </li>
            ))}
          </ol>
          <p className="fine">
            {daysLeftText(plan.daysLeft)} {plan.questionsSeen} of {plan.eligibleQuestions} questions seen.{' '}
            {plan.onTrack
              ? 'At this pace you see every question in time.'
              : 'At this pace you will not see every question in time.'}
          </p>
          <div className="actions">
            <Link
              to={`/certifications/${encodeURIComponent(examCode)}?study=1&count=${today.goal}`}
              className={action}
            >
              Study now
              <span className="sr-only"> {examCode}</span>
            </Link>
            <Link to={editor} className="button">
              Edit plan
              <span className="sr-only"> for {examCode}</span>
            </Link>
          </div>
        </>
      )}
    </li>
  );
}
