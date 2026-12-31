import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { AuthUser } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Done, FormError, PASSWORD_MIN, passwordError, PasswordField, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';

/** `onChanged` is told that every other session has ended. */
export function ChangePassword({ user, onChanged }: { user: AuthUser; onChanged: () => void }) {
  const { update, emailEnabled } = useAuth();
  const [done, setDone] = useState(false);
  const { values, set, errors, formError, busy, form, submit, reset } = useAuthForm({
    initial: { currentPassword: '', newPassword: '' },
    validate: ({ currentPassword, newPassword }) => ({
      currentPassword: currentPassword ? undefined : 'Enter your current password.',
      newPassword: passwordError(newPassword),
    }),
    send: async (body) => {
      setDone(false);
      // The reply carries this tab's new session; other tabs share its cookie.
      update(await api.changePassword(body));
      reset();
      setDone(true);
      onChanged();
    },
    explain: (failure) => {
      if (isApiError(failure, 'INVALID_CREDENTIALS')) {
        return { errors: { currentPassword: 'That is not your current password.' } };
      }
      if (isApiError(failure, 'NO_PASSWORD')) {
        return { message: 'This account signs in with Google and has no password to change.' };
      }
      return null;
    },
    words: { TOO_MANY_ATTEMPTS: 'Too many wrong passwords.' },
  });

  const type = (field: 'currentPassword' | 'newPassword', value: string) => {
    setDone(false);
    set(field, value);
  };

  return (
    <>
      {done && <Done>Your password was changed. Other devices have been signed out.</Done>}
      <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <FormError message={formError} />
        {/* Tells password managers whose password this is. */}
        <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />
        <PasswordField
          id="current-password"
          label="Current password"
          autoComplete="current-password"
          value={values.currentPassword}
          error={errors.currentPassword}
          onChange={(event) => type('currentPassword', event.target.value)}
        />
        <PasswordField
          id="new-password"
          label="New password"
          autoComplete="new-password"
          hint={`At least ${PASSWORD_MIN} characters.`}
          value={values.newPassword}
          error={errors.newPassword}
          onChange={(event) => type('newPassword', event.target.value)}
        />
        <button type="submit" className="button" disabled={busy} aria-busy={busy}>
          {busy ? 'Changing password' : 'Change password'}
        </button>
        {emailEnabled && (
          <p className="auth-forgot">
            <Link to="/forgot-password">Forgot your current password?</Link>
          </p>
        )}
      </form>
    </>
  );
}
