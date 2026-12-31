import { Notice } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import type { SaveStatus } from './saveQueue.ts';

/** "question 3", "questions 3 and 5" */
export function questionNames(numbers: number[]): string {
  if (numbers.length === 1) return `question ${numbers[0]}`;
  return `questions ${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`;
}

export const saveFailureText = (rejected: number[]) =>
  rejected.length
    ? `The server did not accept the change to ${questionNames(rejected)}.`
    : 'Not all changes are saved on the server.';

interface Props {
  timeUp: boolean;
  submitError: string;
  saveStatus: SaveStatus;
  /** 1-based numbers of the questions whose change the server refused. */
  rejected: number[];
  study?: boolean;
  onRetry: () => void;
  onGoto: (index: number) => void;
}

/**
 * The alert sentence stays the same while retries run; counts sit outside it, so a screen
 * reader hears each problem once.
 */
export function ExamBanners({ timeUp, submitError, saveStatus, rejected, study, onRetry, onGoto }: Props) {
  const { pending } = saveStatus;
  const label = study ? 'Session notices' : 'Exam notices';
  if (timeUp) {
    return (
      <section className="exam-banner" aria-label={label}>
        <Notice tone="warning">
          <p role="alert">Time is up. {submitError ? `${submitError} Trying again.` : 'Submitting your answers.'}</p>
          {pending > 0 && (
            <p>
              {plural(pending, 'change')} had not reached the server when time ran out. The server takes changes for only
              a few seconds after that; anything later is not scored.
            </p>
          )}
        </Notice>
      </section>
    );
  }
  if (!saveStatus.failed) return null;
  return (
    <section className="exam-banner" aria-label={label}>
      <Notice tone="error">
        <p role="alert">{saveFailureText(rejected)}</p>
        <p>
          {pending === 1 ? 'One change is' : `${pending} changes are`} not saved. A copy is kept on this device
          {rejected.length === pending ? '.' : ' and sent again automatically.'}
        </p>
        <div className="actions">
          {rejected.map((number) => (
            <button key={number} type="button" className="button button-small" onClick={() => onGoto(number - 1)}>
              Go to question {number}
            </button>
          ))}
          <button type="button" className="button button-small" onClick={onRetry}>
            Retry now
          </button>
        </div>
      </Notice>
    </section>
  );
}
