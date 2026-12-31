/** The signed-in person's own account: one section for each thing that can be looked after. */
import { useTitle } from '../../lib/useTitle.ts';
import { useAuth } from '../auth/AuthProvider.tsx';
import { ResendVerification } from '../auth/resend.tsx';
import { ChangePassword } from './ChangePassword.tsx';
import { SetPassword } from './SetPassword.tsx';

export function AccountPage() {
  useTitle('Account');
  const { user, emailEnabled } = useAuth();
  if (!user) return null;
  return (
    <div className="page account">
      <header className="page-head">
        <h1>Account</h1>
      </header>

      <section className="card" aria-labelledby="account-details">
        <h2 id="account-details">Your details</h2>
        <dl className="account-details">
          <div>
            <dt>Name</dt>
            <dd>
              <bdi>{user.name}</bdi>
            </dd>
          </div>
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
        {user.hasPassword ? <ChangePassword user={user} /> : <SetPassword user={user} />}
      </section>
    </div>
  );
}
