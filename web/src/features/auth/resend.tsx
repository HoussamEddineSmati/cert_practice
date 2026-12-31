/** Sending the verification email again, from the banner, the account page and a link that failed. */
import { useRef, useState } from 'react';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { errorMessage, Notice } from '../../components/States.tsx';
import { limitMessage, MAIL_LIMIT } from '../../lib/limits.ts';
import { useAuth } from './AuthProvider.tsx';

export function ResendVerification() {
  const { update } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const inFlight = useRef(false);

  const send = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      await api.resendVerification();
      setMessage('Email sent. The link works for 24 hours. Check your spam folder too.');
    } catch (failure) {
      if (isApiError(failure, 'ALREADY_VERIFIED')) {
        setMessage('Your email is already verified.');
        // Verified elsewhere: what is shown here catches up.
        api.session().then(
          (session) => session.user && update(session),
          () => {},
        );
      } else setMessage(limitMessage(failure, MAIL_LIMIT) ?? errorMessage(failure));
    }
    inFlight.current = false;
    setBusy(false);
  };

  return (
    <div className="resend">
      <button type="button" className="button" onClick={() => void send()} disabled={busy}>
        {busy ? 'Sending' : 'Send the email again'}
      </button>
      {/* Always there, so that what appears in it is announced. */}
      <p role="status">{message}</p>
    </div>
  );
}

export function VerifyBanner({ email }: { email: string }) {
  return (
    <aside className="verify-banner" aria-label="Email not verified">
      <Notice>
        <p>
          Please verify your email. Open the link in our email to <bdi>{email}</bdi>, or have it sent again.
        </p>
        <ResendVerification />
      </Notice>
    </aside>
  );
}
