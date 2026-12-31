/** Where this account is signed in, and ending those sessions. */
import { useState } from 'react';
import type { SessionInfo } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { errorMessage, ErrorState, Notice, Skeleton } from '../../components/States.tsx';
import { formatDateTime, plural } from '../../lib/format.ts';
import { useAsync } from '../../lib/useAsync.ts';
import { Done } from '../auth/AuthForm.tsx';

/** `version` changes when something else on the page has ended sessions. */
export function Sessions({ version }: { version: number }) {
  const { data, error, loading, reload } = useAsync(api.accountSessions, `sessions:${version}`);
  /** One session, or every one but this. */
  const [ending, setEnding] = useState<SessionInfo | 'others' | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [news, setNews] = useState({ count: 0, text: '' });
  const others = data?.filter((session) => !session.current) ?? [];

  const close = () => {
    setEnding(null);
    setFailure('');
  };

  const end = async () => {
    if (!ending || busy) return;
    setBusy(true);
    setFailure('');
    try {
      let text: string;
      if (ending === 'others') {
        const { ended } = await api.endOtherSessions();
        text = `Signed out ${plural(ended, 'other device')}.`;
      } else {
        await api.endSession(ending.id).catch((reason: unknown) => {
          // Already over is what was asked for.
          if (!isApiError(reason, 'NOT_FOUND')) throw reason;
        });
        text = `Signed out ${ending.device}.`;
      }
      setNews((current) => ({ count: current.count + 1, text }));
      close();
      reload();
    } catch (reason) {
      setFailure(errorMessage(reason));
    }
    setBusy(false);
  };

  return (
    <>
      {data ? (
        <>
          <ul className="session-list">
            {data.map((session) => (
              <li key={session.id}>
                <div>
                  <p>
                    <strong>
                      <bdi>{session.device}</bdi>
                    </strong>
                    {session.current && <span className="tag tag-success">This device</span>}
                  </p>
                  <p className="fine">
                    Signed in {formatDateTime(session.createdAt)}. Last used {formatDateTime(session.lastSeenAt)}.
                  </p>
                </div>
                {!session.current && (
                  <button type="button" className="button button-small" onClick={() => setEnding(session)}>
                    Sign out
                    <span className="sr-only">
                      {' '}
                      {session.device}, signed in {formatDateTime(session.createdAt)}
                    </span>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {others.length > 0 ? (
            <button type="button" className="button" onClick={() => setEnding('others')}>
              Sign out all other devices
            </button>
          ) : (
            <p className="quiet">You are not signed in anywhere else.</p>
          )}
        </>
      ) : loading ? (
        <Skeleton rows={1} label="Loading your devices" />
      ) : (
        <ErrorState error={error} onRetry={reload} title="Your devices could not be loaded" />
      )}

      <Dialog
        open={ending !== null}
        title={ending === 'others' ? 'Sign out all other devices?' : `Sign out ${ending?.device}?`}
        onClose={close}
        locked={busy}
        actions={
          <>
            <button type="button" className="button" onClick={close} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="button button-danger" onClick={() => void end()} disabled={busy}>
              {busy ? 'Signing out' : ending === 'others' ? 'Sign them out' : 'Sign it out'}
            </button>
          </>
        }
      >
        {ending === 'others' ? (
          <p>Every device but this one will have to sign in again.</p>
        ) : (
          ending && (
            <p>
              <bdi>{ending.device}</bdi>, last used {formatDateTime(ending.lastSeenAt)}, will have to sign in again.
            </p>
          )
        )}
        {failure && (
          <div role="alert">
            <Notice tone="error">{failure}</Notice>
          </div>
        )}
      </Dialog>
      {/* After the dialog, so that it has the focus once the dialog has given it back. */}
      {news.count > 0 && <Done key={news.count}>{news.text}</Done>}
    </>
  );
}
