import { useState, type FormEvent } from 'react';
import { api } from '../../api/index.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { errorMessage, Notice } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { forgetAttempt, storedAttemptIds } from '../exam/saveQueue.ts';

export function ResetProgress({ certifications, onDone }: {
  certifications: { examCode: string; title: string }[];
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [exam, setExam] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const close = () => {
    setOpen(false);
    setTyped('');
    setError('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (typed !== 'RESET' || busy) return;
    setBusy(true);
    setError('');
    try {
      // Listed first: afterwards there is no telling which stored entries belonged to this exam.
      const doomed = exam ? (await api.attempts({ examCode: exam })).map((a) => a.id) : storedAttemptIds();
      const { deletedAttempts } = await api.resetProgress(exam || null);
      doomed.forEach(forgetAttempt);
      setMessage(`Deleted ${plural(deletedAttempts, 'attempt')}.`);
      close();
      onDone();
    } catch (failure) {
      setError(errorMessage(failure));
    }
    setBusy(false);
  };

  return (
    <section className="reset" aria-labelledby="reset-title">
      <h2 id="reset-title">Start over</h2>
      <p>Delete attempts and the statistics built from them. The question bank stays.</p>
      <button type="button" className="button button-danger" onClick={() => setOpen(true)}>
        Reset progress
      </button>
      <p role="status">{message}</p>

      <Dialog
        open={open}
        title="Reset progress?"
        onClose={close}
        actions={
          <>
            <button type="button" className="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="reset-form" className="button button-danger" disabled={typed !== 'RESET' || busy}>
              {busy ? 'Deleting' : 'Delete attempts'}
            </button>
          </>
        }
      >
        <form id="reset-form" onSubmit={(event) => void submit(event)}>
          <p>This permanently deletes attempts. It cannot be undone.</p>
          <label className="field">
            <span>What to delete</span>
            <select value={exam} onChange={(event) => setExam(event.target.value)}>
              <option value="">All certifications</option>
              {certifications.map((c) => (
                <option key={c.examCode} value={c.examCode}>
                  {c.examCode} {c.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Type RESET to confirm</span>
            <input type="text" name="confirm" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
          </label>
          {error && (
            <div role="alert">
              <Notice tone="error">{error}</Notice>
            </div>
          )}
        </form>
      </Dialog>
    </section>
  );
}
