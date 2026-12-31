import { Dialog } from '../../components/Dialog.tsx';
import { Notice } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { questionNames } from './ExamBanners.tsx';
import type { Progress } from './reducer.ts';
import type { SubmitPhase } from './useSubmit.ts';

interface Props {
  open: boolean;
  /** Words for a study session, which is finished rather than handed in. */
  study?: boolean;
  total: number;
  progress: Progress;
  phase: SubmitPhase;
  error: string;
  /** 1-based numbers of the questions whose change the server refused. */
  rejected?: number[];
  announcements?: string[];
  onClose: () => void;
  onGoto: (index: number) => void;
  onSubmit: () => void;
  onSubmitWithout?: () => void;
}

function Links({ title, note, numbers, locked, onGoto }: {
  title: string;
  note?: string;
  numbers: number[];
  locked: boolean;
  onGoto: (index: number) => void;
}) {
  return (
    <section className="submit-list">
      <h3>{title}</h3>
      {note && <p className="fine">{note}</p>}
      {numbers.length ? (
        <ul>
          {numbers.map((number) => (
            <li key={number}>
              <button
                type="button"
                className="number-link"
                disabled={locked}
                onClick={() => onGoto(number - 1)}
                aria-label={`Go to question ${number}`}
              >
                {number}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>None.</p>
      )}
    </section>
  );
}

export function SubmitDialog({
  open,
  study,
  total,
  progress,
  phase,
  error,
  rejected = [],
  announcements,
  onClose,
  onGoto,
  onSubmit,
  onSubmitWithout,
}: Props) {
  const busy = phase !== 'idle';
  // Once the request has gone there is nothing left to cancel.
  const locked = phase === 'submitting';
  const retry = Boolean(error) || rejected.length > 0;
  return (
    <Dialog
      open={open}
      solid
      locked={locked}
      announcements={announcements}
      title={study ? 'Finish studying?' : 'Submit exam?'}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button" onClick={onClose} disabled={locked}>
            Keep working
          </button>
          <button type="button" className="button button-primary" onClick={onSubmit} disabled={busy}>
            {phase === 'saving'
              ? 'Saving answers'
              : phase === 'submitting'
                ? study ? 'Finishing' : 'Submitting'
                : retry ? 'Try again' : study ? 'Finish and see results' : 'Submit exam'}
          </button>
        </>
      }
    >
      <p>
        You answered {progress.answered} of {plural(total, 'question')}. After you {study ? 'finish' : 'submit'} you cannot
        change anything. Unanswered questions score zero.
      </p>
      <Links title={`Unanswered (${progress.unanswered.length})`} numbers={progress.unanswered} locked={locked} onGoto={onGoto} />
      {progress.incomplete.length > 0 && (
        <Links
          title={`Incomplete (${progress.incomplete.length})`}
          note="Too few choices selected, or only partly matched or ordered. These count as answered but score zero."
          numbers={progress.incomplete}
          locked={locked}
          onGoto={onGoto}
        />
      )}
      <Links title={`Marked for review (${progress.flagged.length})`} numbers={progress.flagged} locked={locked} onGoto={onGoto} />
      {(error || rejected.length > 0) && (
        <div role="alert">
          <Notice tone="error">
            {error && <p>{error}</p>}
            {rejected.length > 0 && (
              <>
                <p>
                  The server did not accept the change to {questionNames(rejected)}. You can {study ? 'finish' : 'submit'}{' '}
                  with what it saved before.
                </p>
                <button type="button" className="button button-small" onClick={onSubmitWithout} disabled={busy}>
                  {study ? 'Finish' : 'Submit'} without {rejected.length === 1 ? 'that change' : 'those changes'}
                </button>
              </>
            )}
          </Notice>
        </div>
      )}
    </Dialog>
  );
}
