import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../components/Dialog.tsx';
import { errorMessage, Notice } from '../../components/States.tsx';
import { plural } from '../../lib/format.ts';
import { sendUnsent } from './account.ts';
import { useAuth } from './AuthProvider.tsx';

/**
 * Signing out sends what is unsaved first, and asks before throwing away what cannot be sent.
 * The dialog is returned apart from the button, which may sit in a closed menu.
 */
export function useSignOut() {
  const { signOut, leaving } = useAuth();
  const [busy, setBusy] = useState(false);
  const [unsent, setUnsent] = useState(0);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      // Gone to a screen without the button (an exam): the sign-out is given up.
      mounted.current = false;
      leaving.current = false;
    };
  }, [leaving]);

  const run = async (sendFirst: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    leaving.current = true;
    setBusy(true);
    setError('');
    try {
      const left = sendFirst ? await sendUnsent() : 0;
      if (!mounted.current) return;
      if (left) setUnsent(left);
      else {
        await signOut();
        setUnsent(0);
      }
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      inFlight.current = false;
      leaving.current = false;
      setBusy(false);
    }
  };

  const close = () => {
    setUnsent(0);
    setError('');
  };

  const dialog = (
    <Dialog
      open={unsent > 0 || error !== ''}
      title={unsent ? 'Unsaved answers' : 'Could not sign out'}
      onClose={close}
      locked={busy}
      actions={
        <>
          <button type="button" className="button" onClick={close} disabled={busy}>
            Stay signed in
          </button>
          <button
            type="button"
            className={`button ${unsent ? 'button-danger' : 'button-primary'}`}
            onClick={() => void run(!unsent)}
            disabled={busy}
          >
            {unsent ? 'Sign out and delete' : 'Try again'}
          </button>
        </>
      }
    >
      {unsent > 0 && (
        <p>
          {plural(unsent, 'change')} to your answers could not be sent to the server. Signing out deletes{' '}
          {unsent === 1 ? 'it' : 'them'} from this device.
        </p>
      )}
      {error && (
        <div role="alert">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
    </Dialog>
  );

  return { busy, start: () => void run(true), dialog };
}
