import { Link, useSearchParams } from 'react-router-dom';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { useTitle } from '../../lib/useTitle.ts';
import {
  emailError,
  Field,
  FormError,
  GoogleSignIn,
  PASSWORD_MIN,
  passwordError,
  PasswordField,
  useAuthForm,
} from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { authPath } from './paths.ts';

const NAME_MAX = 80;

function nameError(name: string): string | undefined {
  if (!name) return 'Enter your name.';
  return name.length > NAME_MAX ? `Use ${NAME_MAX} characters or fewer.` : undefined;
}

export function SignupPage() {
  useTitle('Create account');
  const [params] = useSearchParams();
  const { signIn } = useAuth();
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { name: '', email: '', password: '' },
    validate: ({ name, email, password }) => ({
      name: nameError(name.trim()),
      email: emailError(email.trim()),
      password: passwordError(password),
    }),
    send: ({ name, email, password }) => signIn(() => api.signup({ name: name.trim(), email: email.trim(), password })),
    explain: (failure) =>
      isApiError(failure, 'EMAIL_TAKEN')
        ? { errors: { email: 'An account with this email already exists. Sign in instead.' } }
        : null,
  });

  return (
    <div className="page auth">
      <header className="page-head">
        <h1>Create an account</h1>
        <p>Your attempts, scores and weak areas are kept with your account.</p>
      </header>
      <div className="auth-card card">
        <GoogleSignIn />
        <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
          <FormError message={formError} />
          <Field
            id="name"
            label="Name"
            type="text"
            autoComplete="name"
            value={values.name}
            error={errors.name}
            onChange={(event) => set('name', event.target.value)}
          />
          <Field
            id="email"
            label="Email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            value={values.email}
            error={errors.email}
            onChange={(event) => set('email', event.target.value)}
          />
          <PasswordField
            autoComplete="new-password"
            hint={`At least ${PASSWORD_MIN} characters.`}
            value={values.password}
            error={errors.password}
            onChange={(event) => set('password', event.target.value)}
          />
          <button type="submit" className="button button-primary button-large" disabled={busy}>
            {busy ? 'Creating account' : 'Create account'}
          </button>
        </form>
        <p className="auth-switch">
          Already have an account? <Link to={authPath('/login', params.get('next'))}>Sign in</Link>
        </p>
      </div>
    </div>
  );
}
