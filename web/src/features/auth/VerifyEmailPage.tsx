import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Notice } from '../../components/States.tsx';
import { useTitle } from '../../lib/useTitle.ts';
import { Done, FormError, useAuthForm } from './AuthForm.tsx';
import { useAuth } from './AuthProvider.tsx';
import { AuthPage, BadLink } from './AuthPage.tsx';
import { dropLinkToken, useLinkToken } from './linkToken.ts';
import { authPath } from './paths.ts';
import { ResendVerification } from './resend.tsx';

export function VerifyEmailPage() {
  useTitle('Verify email');
  const token = useLinkToken();
  // By link, so that a new one pasted into this tab starts afresh.
  return <VerifyLink key={token} token={token} />;
}

function VerifyLink({ token }: { token: string | null }) {
  const { user, emailEnabled, update } = useAuth();
  const [outcome, setOutcome] = useState<'ask' | 'refused' | 'done'>('ask');

  // A button, not the page load: mail scanners open links, and that must not verify anything.
  const { formError, busy, form, submit } = useAuthForm<never>({
    initial: {},
    validate: () => ({}),
    send: async () => {
      try {
        await api.verifyEmail({ token: token! });
      } catch (failure) {
        if (!isApiError(failure, 'LINK_INVALID')) throw failure;
        dropLinkToken(token!);
        return setOutcome('refused');
      }
      dropLinkToken(token!);
      setOutcome('done');
      // So that the banner goes away.
      if (user) {
        api.session().then(
          (session) => session.user && update(session),
          () => {},
        );
      }
    },
  });

  const onward = user ? (
    <Link to="/dashboard">Go to the dashboard</Link>
  ) : (
    <Link to="/login">Sign in</Link>
  );

  if (outcome === 'done') {
    return (
      <AuthPage title="Verify your email">
        <Done>Your email is verified.</Done>
        <p className="auth-switch">{onward}</p>
      </AuthPage>
    );
  }

  // Nothing is left to do, so a link that is missing or refused is no news.
  if (user?.emailVerified && (!token || outcome === 'refused')) {
    return (
      <AuthPage title="Verify your email" focus={outcome === 'refused'}>
        <Notice tone="success">
          Your email <bdi>{user.email}</bdi> is already verified.
        </Notice>
        <p className="auth-switch">{onward}</p>
      </AuthPage>
    );
  }

  if (!token || !emailEnabled || outcome === 'refused') {
    return (
      <BadLink focus={outcome === 'refused'}>
        {emailEnabled && user && !user.emailVerified && <ResendVerification />}
        {emailEnabled && !user && (
          <Link to={authPath('/login', '/account')} className="button button-primary button-large">
            Sign in to get a new link
          </Link>
        )}
        {(user || !emailEnabled) && <p className="auth-switch">{onward}</p>}
      </BadLink>
    );
  }

  return (
    <AuthPage title="Verify your email" intro="Press the button to confirm your email address.">
      <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <FormError message={formError} />
        <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
          {busy ? 'Verifying' : 'Verify email'}
        </button>
      </form>
    </AuthPage>
  );
}
