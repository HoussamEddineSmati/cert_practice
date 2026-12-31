/** A Google-only account gets a password the same way a forgotten one is replaced: by email. */
import { useState } from 'react';
import type { AuthUser } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { MAIL_LIMIT } from '../../lib/limits.ts';
import { Done, FormError, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';

export function SetPassword({ user }: { user: AuthUser }) {
  const { emailEnabled } = useAuth();
  const [sent, setSent] = useState(false);
  const { formError, busy, form, submit } = useAuthForm<never>({
    initial: {},
    validate: () => ({}),
    send: async () => {
      await api.forgotPassword({ email: user.email });
      setSent(true);
    },
    words: MAIL_LIMIT,
  });

  if (!emailEnabled) return <p>You sign in with Google. This site does not send emails, so a password cannot be added.</p>;
  if (sent) {
    return (
      <Done>
        A link is on its way to <bdi>{user.email}</bdi>. If it does not arrive, try again later.
      </Done>
    );
  }
  return (
    <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
      <p>You sign in with Google. To also sign in with a password, set one with a link we email you.</p>
      {/* The server keeps the Google link through a reset for these addresses only. */}
      {!user.email.endsWith('@gmail.com') && (
        <p>
          This disconnects Google sign-in. To connect it again, choose Google, then sign in once with your new password.
        </p>
      )}
      <FormError message={formError} />
      <button type="submit" className="button" disabled={busy} aria-busy={busy}>
        {busy ? 'Sending' : 'Email me a link to set a password'}
      </button>
    </form>
  );
}
