import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/index.ts';
import { MAIL_LIMIT } from '../../lib/limits.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { Done, emailError, Field, FormError, useAuthForm } from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { AuthPage } from './AuthPage.tsx';

export function ForgotPasswordPage() {
  useTitle('Forgot password');
  const { user, emailEnabled } = useAuth();
  const [sent, setSent] = useState(false);
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { email: '' },
    validate: ({ email }) => ({ email: emailError(email.trim()) }),
    send: async ({ email }) => {
      await api.forgotPassword({ email: email.trim() });
      setSent(true);
    },
    words: MAIL_LIMIT,
  });
  const back = user ? <Link to="/account">Back to your account</Link> : <Link to="/login">Back to sign in</Link>;

  if (!emailEnabled) {
    return (
      <AuthPage title="Forgot your password?" intro="This site does not send emails, so it cannot reset a password.">
        <p className="auth-switch">{back}</p>
      </AuthPage>
    );
  }
  return (
    <AuthPage title="Forgot your password?" intro="We will email you a link to set a new one.">
      {sent ? (
        <Done>
          If there is an account for that address, we have sent it a link. The link works for 1 hour. Check your spam
          folder if you do not see it.
        </Done>
      ) : (
        <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <FormError message={formError} />
          <Field
            id="email"
            label="Email"
            type="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={values.email}
            error={errors.email}
            onChange={(event) => set('email', event.target.value)}
          />
          <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
            {busy ? 'Sending' : 'Send the link'}
          </button>
        </form>
      )}
      <p className="auth-switch">{back}</p>
    </AuthPage>
  );
}
