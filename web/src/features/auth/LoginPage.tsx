import { Link, useLocation, useSearchParams } from 'react-router-dom';
import type { AuthErrorCode } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { isApiError } from '../../api/client.ts';
import { Notice } from '../../components/States.tsx';
import { useTitle } from '../../lib/useTitle.ts';
import { emailError, Field, FormError, GoogleSignIn, PasswordField, useAuthForm } from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { authPath } from './paths.ts';

const GOOGLE_ERRORS: Record<AuthErrorCode, string> = {
  google_failed: 'Google sign-in did not work. Try again, or use your email and password.',
  google_cancelled: 'Google sign-in was cancelled.',
  google_unverified:
    'Google has not verified that email address, so it cannot be used to sign in. Verify it with Google, or use your email and password.',
  google_link_required: 'An account with this email already exists. Sign in with your password once to connect Google.',
  google_too_many:
    'Too many sign-ups from your network. Try again later. If you already have an account, you can still sign in.',
  google_cookies:
    'Google sign-in could not be completed. Your browser may be blocking cookies, or it took more than 10 minutes. Allow cookies for this site, then try again.',
};

export function LoginPage() {
  useTitle('Sign in');
  const { expired, emailEnabled, signIn } = useAuth();
  const [params] = useSearchParams();
  const passwordReset = (useLocation().state as { passwordReset?: boolean } | null)?.passwordReset === true;
  const code = params.get('error');
  const googleError = code && Object.hasOwn(GOOGLE_ERRORS, code) ? GOOGLE_ERRORS[code as AuthErrorCode] : '';

  const { values, set, errors, formError, busy, tried, form, submit } = useAuthForm({
    initial: { email: '', password: '' },
    validate: ({ email, password }) => ({
      email: emailError(email.trim()),
      password: password ? undefined : 'Enter your password.',
    }),
    send: ({ email, password }) => signIn(() => api.login({ email: email.trim(), password })),
    explain: (failure) =>
      isApiError(failure, 'INVALID_CREDENTIALS') ? { message: 'That email and password do not match.' } : null,
  });

  return (
    <div className="page auth">
      <header className="page-head">
        <h1>Sign in</h1>
      </header>
      <div className="auth-card card">
        {!tried && passwordReset && (
          <div role="status">
            <Notice tone="success">Your password was changed. Sign in with your new password.</Notice>
          </div>
        )}
        {expired && (
          <div role="status">
            <Notice tone="warning">
              Your session ended. Sign in again to continue. Answers that were not yet saved are kept on this device.
            </Notice>
          </div>
        )}
        {!tried && googleError && (
          <div role="alert">
            <Notice tone={code === 'google_cancelled' ? 'info' : 'error'}>{googleError}</Notice>
          </div>
        )}
        <GoogleSignIn />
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
          <PasswordField
            autoComplete="current-password"
            value={values.password}
            error={errors.password}
            onChange={(event) => set('password', event.target.value)}
          />
          {emailEnabled && (
            <p className="auth-forgot">
              <Link to="/forgot-password">Forgot your password?</Link>
            </p>
          )}
          <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
            {busy ? 'Signing in' : 'Sign in'}
          </button>
        </form>
        <p className="auth-switch">
          New here? <Link to={authPath('/signup', params.get('next'))}>Create an account</Link>
        </p>
      </div>
    </div>
  );
}
