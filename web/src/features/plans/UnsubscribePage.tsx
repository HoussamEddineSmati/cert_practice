/** Where the link in a reminder email leads. Nobody needs to sign in. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { useTitle } from '../../lib/useTitle.ts';
import { Done, FormError, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';
import { AuthPage, BadLink } from '../auth/AuthPage.tsx';
import { dropLinkToken, useLinkToken } from '../auth/linkToken.ts';

export function UnsubscribePage() {
  useTitle('Unsubscribe');
  const token = useLinkToken();
  // By link, so that a new one pasted into this tab starts afresh.
  return <Unsubscribe key={token} token={token} />;
}

function Unsubscribe({ token }: { token: string | null }) {
  const { user } = useAuth();
  const [outcome, setOutcome] = useState<'ask' | 'refused' | 'done'>('ask');

  // A button, not the page load: mail scanners open links, and that must not change anything.
  const { formError, busy, form, submit } = useAuthForm<never>({
    initial: {},
    validate: () => ({}),
    send: async () => {
      try {
        await api.unsubscribeReminders(token!);
      } catch (failure) {
        if (!isApiError(failure, 'LINK_INVALID')) throw failure;
        dropLinkToken(token!);
        return setOutcome('refused');
      }
      dropLinkToken(token!);
      setOutcome('done');
    },
  });

  const onward = user ? <Link to="/dashboard">Go to the dashboard</Link> : <Link to="/login">Sign in</Link>;

  if (outcome === 'done') {
    return (
      <AuthPage title="Reminder emails">
        <Done>You will get no more reminder emails. You can turn them on again in your study plan.</Done>
        <p className="auth-switch">{onward}</p>
      </AuthPage>
    );
  }
  if (!token || outcome === 'refused') {
    return (
      <BadLink focus={outcome === 'refused'}>
        <p>To stop reminder emails, sign in and turn them off in your study plan.</p>
        <p className="auth-switch">{onward}</p>
      </BadLink>
    );
  }
  return (
    <AuthPage title="Reminder emails" intro="Press the button to stop the study reminders.">
      <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <FormError message={formError} />
        <button type="submit" className="button button-primary button-large" disabled={busy} aria-busy={busy}>
          {busy ? 'Stopping' : 'Stop reminder emails'}
        </button>
      </form>
    </AuthPage>
  );
}
