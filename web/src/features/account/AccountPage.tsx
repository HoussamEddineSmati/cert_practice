/** The signed-in person's own account: one section for each thing that can be looked after. */
import { useState } from 'react';
import { useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { ResendVerification } from '../auth/resend.tsx';
import { ChangePassword } from './ChangePassword.tsx';
import { NameForm } from './NameForm.tsx';
import { Sessions } from './Sessions.tsx';
import { SetPassword } from './SetPassword.tsx';
import { TwoStep } from './TwoStep.tsx';

export function AccountPage() {
  useTitle('Account');
  const { user, emailEnabled } = useAuth();
  /** Counts what ended other sessions, so that the list of them is asked for again. */
  const [ended, setEnded] = useState(0);
  const sessionsEnded = () => setEnded((n) => n + 1);
  if (!user) return null;
  const { available, enabled } = user.twoFactor;
  return (
    <div className="page account">
      <header className="page-head">
        <h1>Account</h1>
      </header>

      <section className="card" aria-labelledby="account-details">
        <h2 id="account-details">Your details</h2>
        <NameForm user={user} />
        <dl className="account-details">
          <div>
            <dt>Email</dt>
            <dd>
              <bdi>{user.email}</bdi>
              {user.emailVerified ? (
                <span className="tag tag-success">Verified</span>
              ) : (
                emailEnabled && <span className="tag">Not verified</span>
              )}
            </dd>
          </div>
        </dl>
        {!user.emailVerified && emailEnabled && <ResendVerification />}
      </section>

      <section className="card" aria-labelledby="account-password">
        <h2 id="account-password">Password</h2>
        {user.hasPassword ? <ChangePassword user={user} onChanged={sessionsEnded} /> : <SetPassword user={user} />}
      </section>

      {(available || enabled) && (
        // Focusable, for the link to it from the question bank.
        <section id="two-step" className="card" aria-labelledby="account-two-step" tabIndex={-1}>
          <h2 id="account-two-step">Two-step sign-in</h2>
          <TwoStep user={user} onEnabled={sessionsEnded} />
        </section>
      )}

      <section className="card" aria-labelledby="account-sessions">
        <h2 id="account-sessions">Signed-in devices</h2>
        <Sessions version={ended} />
      </section>
    </div>
  );
}
