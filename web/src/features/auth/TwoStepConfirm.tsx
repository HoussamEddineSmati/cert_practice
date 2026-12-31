/**
 * What an administrator with two-step sign-in sees before the question bank, once in each session: as a
 * page on arriving, and as a dialog over the work when the confirmation runs out in the middle of it.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { onTwoFactorRequired } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { Notice } from '../../components/States.tsx';
import { useTitle } from '../../lib/useTitle.ts';
import { FormError, useAuthForm } from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { AuthPage } from './AuthPage.tsx';
import { cleanCode, CODE_WORDS, CodeField, codeError, explainCode } from './codes.tsx';

export function TwoStepConfirm({ available }: { available: boolean }) {
  useTitle('Confirm it is you');
  return (
    <AuthPage title="Confirm it is you" intro="The question bank asks for a second step." focus>
      {available ? (
        // The page asked for takes this one's place: the focus goes to it.
        <ConfirmForm onConfirmed={() => document.getElementById('main')?.focus()} />
      ) : (
        <Unavailable />
      )}
    </AuthPage>
  );
}

/** The page stays as it is underneath, inert while the dialog is open, so that nothing typed is lost. */
export function StepUp({ needed, available, children }: { needed: boolean; available: boolean; children: ReactNode }) {
  /** Closed without a code, to read or copy what is underneath. */
  const [dismissed, setDismissed] = useState(false);
  const open = needed && !dismissed;
  const body = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  if (!needed && dismissed) setDismissed(false);
  // The next thing refused asks again.
  useEffect(() => onTwoFactorRequired(() => setDismissed(false)), []);
  // These run after the dialog's own effect, so the field can take the focus and be given it back.
  useEffect(() => {
    if (open) body.current?.querySelector('input')?.focus();
    // The button that was pressed may have been busy, and so unable to take the focus back.
    else if (wasOpen.current && document.activeElement === document.body) document.getElementById('main')?.focus();
    wasOpen.current = open;
  }, [open]);

  return (
    <>
      {children}
      <Dialog open={open} title="Confirm it is you" onClose={() => setDismissed(true)}>
        <div ref={body}>
          <p>Your confirmation has run out. What you typed is still there: enter a code, then try again.</p>
          {available ? <ConfirmForm /> : <Unavailable />}
        </div>
      </Dialog>
    </>
  );
}

function Unavailable() {
  return (
    <Notice tone="error">
      This server cannot check codes just now, so the question bank stays closed. The README says how to recover.
    </Notice>
  );
}

function ConfirmForm({ onConfirmed }: { onConfirmed?: () => void }) {
  const { update } = useAuth();
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { code: '' },
    validate: ({ code }) => ({ code: codeError(code) }),
    send: async ({ code }) => {
      const session = await api.twoFactorConfirm(cleanCode(code));
      onConfirmed?.();
      update(session);
    },
    explain: explainCode,
    words: CODE_WORDS,
  });

  return (
    <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
      <FormError message={formError} />
      <CodeField
        value={values.code}
        error={errors.code}
        hint="From your authenticator app, or one of your recovery codes."
        onChange={(value) => set('code', value)}
      />
      <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
        {busy ? 'Checking' : 'Confirm'}
      </button>
    </form>
  );
}
