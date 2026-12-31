import { startTransition, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { Done, FormError, PASSWORD_MIN, passwordError, PasswordField, useAuthForm } from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { AuthPage, BadLink } from './AuthPage.tsx';
import { dropLinkToken, useLinkToken } from './linkToken.ts';

export function ResetPasswordPage() {
  useTitle('Reset password');
  const token = useLinkToken();
  // By link, so that a new one pasted into this tab starts afresh.
  return <ResetLink key={token} token={token} />;
}

function ResetLink({ token }: { token: string | null }) {
  const { user, emailEnabled, update } = useAuth();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<'form' | 'refused' | 'done' | 'unchecked'>('form');

  const toSignIn = () => navigate('/login', { replace: true, state: { passwordReset: true } });

  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { password: '' },
    validate: ({ password }) => ({ password: passwordError(password) }),
    send: async ({ password }) => {
      try {
        await api.resetPassword({ token: token!, password });
      } catch (failure) {
        if (!isApiError(failure, 'LINK_INVALID')) throw failure;
        dropLinkToken(token!);
        return setOutcome('refused');
      }
      dropLinkToken(token!);
      if (!user) return toSignIn();
      // Every session of the link's account has ended, which may include the one in this browser.
      const session = await api.session().catch(() => null);
      if (!session) return setOutcome('unchecked');
      if (session.user) return setOutcome('done');
      // Together, or the page would be drawn anew for a signed-out visitor before it is left.
      startTransition(() => {
        update(session);
        void toSignIn();
      });
    },
  });

  if (outcome === 'done') {
    return (
      <AuthPage title="Set a new password">
        <Done>Your password was changed. You are still signed in here: sign out before you use the new password.</Done>
        <p className="auth-switch">
          <Link to="/dashboard">Go to the dashboard</Link>
        </p>
      </AuthPage>
    );
  }

  if (outcome === 'unchecked') {
    return (
      <AuthPage title="Set a new password">
        <Done>Your password was changed.</Done>
        <p className="auth-switch">
          {/* A page load, which asks again who is signed in here: that is not known. */}
          <a href="/login">Sign in</a>
        </p>
      </AuthPage>
    );
  }

  // With emails off, no link can be good.
  if (!token || !emailEnabled || outcome === 'refused') {
    return (
      <BadLink focus={outcome === 'refused'}>
        {emailEnabled && (
          <Link to="/forgot-password" className="button button-primary button-large">
            Send a new link
          </Link>
        )}
        <p className="auth-switch">
          {user ? <Link to="/account">Go to your account</Link> : <Link to="/login">Back to sign in</Link>}
        </p>
      </BadLink>
    );
  }

  return (
    <AuthPage title="Set a new password" intro="You will be signed out on all devices.">
      <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <FormError message={formError} />
        <PasswordField
          label="New password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN} characters.`}
          value={values.password}
          error={errors.password}
          onChange={(event) => set('password', event.target.value)}
        />
        <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
          {busy ? 'Saving' : 'Set new password'}
        </button>
      </form>
    </AuthPage>
  );
}
