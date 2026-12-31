/** The study plan of one exam: a date, the days, a goal for each and, where mail works, a reminder. */
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { CertificationDetail, StudyPlanView } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { EmptyState, errorMessage, ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { formatDate } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { Done, Field, FormError, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';
import { dateIn, GOAL_MAX, GOAL_MIN, reminderTime, timeZone, WEEKDAYS, yearAfter } from './planModel.ts';

export function PlanPage() {
  const { code = '' } = useParams();
  const examCode = code.toUpperCase();
  useTitle(`Study plan for ${examCode}`);
  const { data, error, loading, reload } = useAsync(async (signal) => {
    const [found, plans] = await Promise.all([
      api.certification(examCode, signal).catch((reason: unknown) => {
        if (!isApiError(reason, 'NOT_FOUND')) throw reason;
        return { missing: reason };
      }),
      api.plans(signal),
    ]);
    const plan = plans.find((other) => other.examCode === examCode) ?? null;
    if (!('missing' in found)) return { examCode, detail: found, plan };
    // An exam that has left the catalog keeps its plan, so that it can be removed.
    if (!plan) throw found.missing;
    return { examCode, detail: null, plan };
  }, examCode);
  const loaded = data?.examCode === examCode ? data : undefined;
  const retired = loaded?.detail === null;
  const certification = `/certifications/${encodeURIComponent(examCode)}`;

  return (
    <div className="page plan">
      <header className="page-head">
        <p className="breadcrumb">
          {retired ? <Link to="/dashboard">Dashboard</Link> : <Link to={certification}>About {examCode}</Link>}
        </p>
        <h1>Study plan for {examCode}</h1>
        {loaded && <p>{loaded.detail?.title ?? loaded.plan?.title}</p>}
      </header>
      {loaded ? (
        <Editor key={examCode} examCode={examCode} detail={loaded.detail} existing={loaded.plan} />
      ) : loading ? (
        <Skeleton label="Loading your plan" />
      ) : isApiError(error, 'NOT_FOUND') ? (
        <EmptyState
          title="No such certification"
          action={
            <Link to="/certifications" className="button button-primary">
              Browse exams
            </Link>
          }
        />
      ) : (
        <ErrorState error={error} onRetry={reload} />
      )}
    </div>
  );
}

/** `detail` is null for an exam that is no longer offered: its plan can only be deleted. */
function Editor({ examCode, detail, existing }: {
  examCode: string;
  detail: CertificationDetail | null;
  existing: StudyPlanView | null;
}) {
  const [plan, setPlan] = useState(existing);
  /** Starts the form again, after the plan is deleted. */
  const [made, setMade] = useState(0);
  const [news, setNews] = useState({ count: 0, text: '' });
  const say = (text: string) => setNews((current) => ({ count: current.count + 1, text }));
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  if (detail && !detail.eligibleQuestions && !plan) {
    return (
      <EmptyState title="No practice questions yet">A plan can be made once there are questions to practise.</EmptyState>
    );
  }

  const close = () => {
    setDeleting(false);
    setFailure('');
  };

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setFailure('');
    try {
      await api.deletePlan(examCode).catch((reason: unknown) => {
        // Already gone is what was asked for.
        if (!isApiError(reason, 'NOT_FOUND')) throw reason;
      });
      setPlan(null);
      setMade((n) => n + 1);
      close();
      say('Plan deleted.');
    } catch (reason) {
      setFailure(errorMessage(reason));
    }
    setBusy(false);
  };

  return (
    <>
      {detail && plan && plan.daysLeft < 0 && (
        <Notice tone="warning">
          The exam date of this plan, {formatDate(plan.targetDate)}, has passed. Choose a new date.
        </Notice>
      )}
      {detail ? (
        <PlanForm
          key={made}
          examCode={examCode}
          plan={plan}
          onEdit={() => setNews({ count: 0, text: '' })}
          onSaved={(saved) => {
            setPlan(saved);
            say('Plan saved.');
          }}
          onDelete={() => setDeleting(true)}
        />
      ) : (
        plan && (
          <>
            <Notice tone="warning">This exam is no longer offered, so its plan cannot be changed.</Notice>
            <div className="actions">
              <button type="button" className="button button-danger" onClick={() => setDeleting(true)}>
                Delete plan
              </button>
            </div>
          </>
        )
      )}
      <Dialog
        open={deleting}
        title="Delete this plan?"
        onClose={close}
        locked={busy}
        actions={
          <>
            <button type="button" className="button" onClick={close} disabled={busy}>
              Keep it
            </button>
            <button type="button" className="button button-danger" onClick={() => void remove()} disabled={busy}>
              {busy ? 'Deleting' : 'Delete plan'}
            </button>
          </>
        }
      >
        <p>The plan and its reminders are removed. Your attempts and scores stay.</p>
        {failure && (
          <div role="alert">
            <Notice tone="error">{failure}</Notice>
          </div>
        )}
      </Dialog>
      {/* After the dialog, so that it has the focus once the dialog has given it back. */}
      {news.count > 0 && <Done key={news.count}>{news.text}</Done>}
      {plan && (
        <p>
          <Link to="/dashboard" className="link-alone">
            See today’s goal on the dashboard
          </Link>
        </p>
      )}
    </>
  );
}

type FieldName = 'targetDate' | 'days' | 'questionsPerDay';

function PlanForm({ examCode, plan, onEdit, onSaved, onDelete }: {
  examCode: string;
  plan: StudyPlanView | null;
  onEdit: () => void;
  onSaved: (plan: StudyPlanView) => void;
  onDelete: () => void;
}) {
  const { user, remindersEnabled } = useAuth();
  const [reminders, setReminders] = useState(plan?.reminders ?? false);
  const zone = timeZone();
  const today = dateIn(zone);
  const last = yearAfter(today);
  const { values, set, errors, formError, busy, form, submit, reset } = useAuthForm<FieldName>({
    initial: {
      // A date that has passed is not offered again.
      targetDate: plan && plan.targetDate >= today ? plan.targetDate : '',
      days: (plan?.days ?? [1, 2, 3, 4, 5]).join(''),
      questionsPerDay: String(plan?.questionsPerDay ?? 20),
    },
    validate: ({ targetDate, days, questionsPerDay }) => {
      const goal = Number(questionsPerDay);
      return {
        targetDate: !targetDate
          ? 'Choose the date of your exam.'
          : targetDate < today || targetDate > last
            ? `Choose a date from ${formatDate(today)} to ${formatDate(last)}.`
            : undefined,
        days: days ? undefined : 'Choose at least one day.',
        questionsPerDay:
          /^\d+$/.test(questionsPerDay) && goal >= GOAL_MIN && goal <= GOAL_MAX
            ? undefined
            : `Enter a whole number from ${GOAL_MIN} to ${GOAL_MAX}.`,
      };
    },
    send: async ({ targetDate, days, questionsPerDay }) => {
      const saved = await api.savePlan(examCode, {
        targetDate,
        days: [...days].map(Number).sort(),
        questionsPerDay: Number(questionsPerDay),
        reminders,
        timeZone: zone,
      });
      reset();
      // What was saved stays in the form, which `reset` has just put back to what it opened with.
      set('targetDate', targetDate);
      set('days', days);
      set('questionsPerDay', questionsPerDay);
      onSaved(saved);
    },
    explain: (failure) =>
      isApiError(failure, 'NO_QUESTIONS') ? { message: 'This exam has no practice questions yet.' } : null,
  });

  const change = (field: FieldName, value: string) => {
    onEdit();
    set(field, value);
  };
  const unavailable = !remindersEnabled
    ? 'Reminders are not available on this site yet.'
    : !user?.emailVerified
      ? 'Reminders need a verified email address.'
      : null;
  // Where none are sent there is nothing to turn on, but one that is already on can still be turned off.
  const offered = remindersEnabled || (plan?.reminders ?? false);

  return (
    <form ref={form} className="card plan-form" onSubmit={(event) => void submit(event)} noValidate>
      <FormError message={formError} />
      <Field
        id="targetDate"
        label="Exam date"
        type="date"
        min={today}
        max={last}
        value={values.targetDate}
        error={errors.targetDate}
        onChange={(event) => change('targetDate', event.target.value)}
      />
      <fieldset aria-describedby={errors.days ? 'days-help' : undefined}>
        <legend>Days you study</legend>
        <div className="choice-row">
          {WEEKDAYS.map((name, day) => (
            <label key={name} className="choice">
              <input
                type="checkbox"
                checked={values.days.includes(String(day))}
                aria-invalid={errors.days ? true : undefined}
                onChange={(event) =>
                  change('days', event.target.checked ? values.days + day : values.days.replace(String(day), ''))
                }
              />
              <span>{name}</span>
            </label>
          ))}
        </div>
        {errors.days && (
          <p id="days-help" className="helper is-error">
            {errors.days}
          </p>
        )}
      </fieldset>
      <Field
        id="questionsPerDay"
        label="Questions per day"
        type="number"
        inputMode="numeric"
        min={GOAL_MIN}
        max={GOAL_MAX}
        hint={`From ${GOAL_MIN} to ${GOAL_MAX}.`}
        value={values.questionsPerDay}
        error={errors.questionsPerDay}
        onChange={(event) => change('questionsPerDay', event.target.value)}
      />
      <div className="plan-reminder">
        {offered && (
          <label className="choice">
            <input
              type="checkbox"
              role="switch"
              checked={reminders}
              // One that is already on can still be turned off.
              disabled={unavailable !== null && !reminders}
              aria-describedby="reminder-help"
              onChange={(event) => {
                onEdit();
                setReminders(event.target.checked);
              }}
            />
            <span>Email me a reminder</span>
          </label>
        )}
        <p id="reminder-help" className="fine">
          {unavailable ?? `On a day you study, if the goal is not reached yet. Sent ${reminderTime()}.`}
        </p>
        {remindersEnabled && !user?.emailVerified && (
          <p className="fine">
            <Link to="/account" className="link-alone">
              Verify your email on the account page
            </Link>
          </p>
        )}
      </div>
      <p className="fine">Days are counted in your time zone, {zone}.</p>
      <div className="actions">
        <button type="submit" className="button button-primary" disabled={busy}>
          {busy ? 'Saving' : plan ? 'Save changes' : 'Save plan'}
        </button>
        {plan && (
          <button type="button" className="button button-danger" onClick={onDelete} disabled={busy}>
            Delete plan
          </button>
        )}
      </div>
    </form>
  );
}
