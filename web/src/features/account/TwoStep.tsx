/** Two-step sign-in for an administrator: turning it on, new recovery codes, and turning it off. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AuthUser } from '../../../../shared/contract.ts';
import { isApiError } from '../../api/client.ts';
import { api } from '../../api/index.ts';
import { QrCode } from '../../components/QrCode.tsx';
import { Notice } from '../../components/States.tsx';
import { Done, FormError, PasswordField, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';
import { cleanCode, CODE_WORDS, CodeField, codeError, explainCode } from '../auth/codes.tsx';
import { RecoveryCodes } from './RecoveryCodes.tsx';

interface Setup {
  secret: string;
  otpauthUrl: string;
}

/** `onEnabled` is told that every other session has ended. */
export function TwoStep({ user, onEnabled }: { user: AuthUser; onEnabled: () => void }) {
  const { update } = useAuth();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  /** The setup was left, so the button that started it gets the focus back. */
  const [cancelled, setCancelled] = useState(false);
  const [news, setNews] = useState({ count: 0, text: '' });
  /** It was turned on, but the reply with the recovery codes never arrived. */
  const [unseen, setUnseen] = useState(false);
  /** The codes on screen replace earlier ones; they did not just turn this on. */
  const [renewed, setRenewed] = useState(false);
  /** The setup was left without learning whether it had been turned on. */
  const [unsure, setUnsure] = useState(false);
  const say = (text: string) => setNews((current) => ({ count: current.count + 1, text }));

  /** The server's word on the account, after it has changed. */
  const refresh = () =>
    api.session().then(
      (session) => session.user && update(session),
      () => {},
    );

  if (codes) {
    return (
      <RecoveryCodes
        codes={codes}
        onSaved={() => {
          setUnseen(false);
          setUnsure(false);
          setCodes(null);
          say(renewed ? 'Your new recovery codes are in use.' : 'Two-step sign-in is on.');
        }}
      />
    );
  }

  return (
    <>
      {news.count > 0 && <Done key={news.count}>{news.text}</Done>}
      {(unseen || (unsure && user.twoFactor.enabled)) && <CodesNotShown />}
      {unsure && !user.twoFactor.enabled && <NotKnown />}
      {user.twoFactor.enabled ? (
        <Enabled
          available={user.twoFactor.available}
          onCodes={(made) => {
            setRenewed(true);
            setCodes(made);
          }}
          onDisabled={() => {
            setUnseen(false);
            setUnsure(false);
            say('Two-step sign-in is off.');
          }}
        />
      ) : setup ? (
        <Enrol
          setup={setup}
          onCancel={(notKnown) => {
            setSetup(null);
            setUnsure(notKnown);
            setCancelled(true);
          }}
          onDone={(made) => {
            setSetup(null);
            setUnsure(false);
            setRenewed(false);
            setCodes(made);
            onEnabled();
            void refresh();
          }}
          // An earlier try got through: the server has it on, and has ended the other sessions.
          onAlready={async () => {
            await refresh();
            setSetup(null);
            setUnseen(true);
            onEnabled();
          }}
        />
      ) : (
        <Start
          user={user}
          focus={cancelled}
          onSetup={(made) => {
            setCancelled(false);
            setNews({ count: 0, text: '' });
            setUnsure(false);
            setSetup(made);
          }}
          onAlready={() => {
            // After an unconfirmed "Turn on", it was that try which ended the other sessions.
            if (unsure) onEnabled();
            void refresh();
          }}
        />
      )}
    </>
  );
}

function CodesNotShown() {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => region.current?.focus(), []);
  return (
    <div ref={region} role="alert" tabIndex={-1}>
      <Notice tone="warning">Two-step sign-in is on, but your recovery codes were not shown. Make new ones now.</Notice>
    </div>
  );
}

function NotKnown() {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => region.current?.focus(), []);
  return (
    <div ref={region} role="alert" tabIndex={-1}>
      <Notice tone="warning">
        It could not be checked whether two-step sign-in was turned on. Reload this page once you are connected. If it is
        on, make new recovery codes.
      </Notice>
    </div>
  );
}

/** A request whose reply never arrived, or says nothing about what was done. */
const unanswered = (failure: unknown) =>
  !isApiError(failure) || failure.status === 0 || failure.status >= 500 || failure.code === 'BAD_RESPONSE';

/** Whether the server has it on; null when it cannot say. */
const isOn = () =>
  api.session().then(
    (session) => session.user?.twoFactor.enabled ?? null,
    () => null,
  );

function Start({ user, focus, onSetup, onAlready }: {
  user: AuthUser;
  focus: boolean;
  onSetup: (setup: Setup) => void;
  onAlready: () => void;
}) {
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { password: '' },
    validate: ({ password }) => ({
      password: !user.hasPassword || password ? undefined : 'Enter your password.',
    }),
    send: async ({ password }) => {
      try {
        onSetup(await api.twoFactorSetup(user.hasPassword ? { password } : {}));
      } catch (failure) {
        // Turned on elsewhere: what is shown here catches up.
        if (isApiError(failure) && failure.status === 409) return onAlready();
        throw failure;
      }
    },
    explain: (failure) =>
      isApiError(failure, 'INVALID_CREDENTIALS') ? { errors: { password: 'That is not your password.' } } : null,
    words: { TOO_MANY_ATTEMPTS: 'Too many wrong passwords.' },
  });

  return (
    <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
      <p>
        The question bank then asks for a code from an authenticator app on your phone, as well as your sign-in. The rest
        of the site stays as it is.
      </p>
      <FormError message={formError} />
      {user.hasPassword && (
        <PasswordField
          id="two-step-password"
          label="Your password"
          autoComplete="current-password"
          value={values.password}
          error={errors.password}
          onChange={(event) => set('password', event.target.value)}
        />
      )}
      <button type="submit" className="button" disabled={busy} aria-busy={busy} autoFocus={focus}>
        {busy ? 'Setting up' : 'Set up two-step sign-in'}
      </button>
    </form>
  );
}

function Enrol({ setup, onCancel, onDone, onAlready }: {
  setup: Setup;
  /** `notKnown`: it may have been turned on, and the server could not be asked. */
  onCancel: (notKnown: boolean) => void;
  onDone: (codes: string[]) => void;
  onAlready: () => Promise<void>;
}) {
  const [copied, setCopied] = useState('');
  /** A "Turn on" got no reply, and nor did the question of what came of it. */
  const notKnown = useRef(false);
  const [leaving, setLeaving] = useState(false);
  // The button that led here is gone. The steps, not the field: a phone would open its keyboard over the code.
  const steps = useRef<HTMLOListElement>(null);
  // Before the page can be used: an ordinary effect runs a moment later, and can take the focus back
  // from someone already typing the code.
  useLayoutEffect(() => steps.current?.focus(), []);
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { code: '' },
    validate: ({ code }) => ({ code: codeError(code) }),
    send: async ({ code }) => {
      try {
        onDone((await api.twoFactorEnable(cleanCode(code))).recoveryCodes);
      } catch (failure) {
        if (isApiError(failure, 'TWO_FACTOR_ENABLED')) return onAlready();
        if (unanswered(failure)) {
          const on = await isOn();
          if (on) return onAlready();
          notKnown.current = on === null;
        }
        throw failure;
      }
    },
    explain: explainCode,
    words: CODE_WORDS,
  });

  const cancel = async () => {
    if (!notKnown.current) return onCancel(false);
    setLeaving(true);
    const on = await isOn();
    if (on) return onAlready();
    onCancel(on === null);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(setup.secret);
      setCopied('Key copied.');
    } catch {
      setCopied('The key could not be copied. Select it and copy it by hand.');
    }
  };

  return (
    <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
      <ol ref={steps} className="steps" tabIndex={-1}>
        <li>Scan this code with your authenticator app, or type the key into it.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <QrCode text={setup.otpauthUrl} label="QR code to add this account to an authenticator app" />
      <div className="secret">
        <span className="fine">Key</span>
        <code data-testid="two-step-key">{setup.secret.replace(/(.{4})(?=.)/g, '$1 ')}</code>
        <button type="button" className="button button-small" onClick={() => void copy()}>
          Copy key
        </button>
      </div>
      <p role="status">{copied}</p>
      <FormError message={formError} />
      <CodeField
        digits
        value={values.code}
        error={errors.code}
        hint="Turning this on signs out your other devices."
        onChange={(value) => set('code', value)}
      />
      <div className="actions">
        <button type="submit" className="button button-primary" disabled={busy || leaving} aria-busy={busy}>
          {busy ? 'Checking' : 'Turn on'}
        </button>
        <button type="button" className="button" onClick={() => void cancel()} disabled={busy || leaving}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Enabled({ available, onCodes, onDisabled }: {
  available: boolean;
  onCodes: (codes: string[]) => void;
  onDisabled: () => void;
}) {
  const [action, setAction] = useState<'codes' | 'off' | null>(null);
  /** The form that was cancelled, whose button gets the focus back. */
  const [left, setLeft] = useState<'codes' | 'off' | null>(null);

  if (!available) {
    return (
      <Notice tone="error">
        Two-step sign-in is on, but this server cannot check codes just now. The README says how to recover.
      </Notice>
    );
  }
  return (
    <>
      <p>
        <span className="tag tag-success">On</span> The question bank asks for a code in each new session.
      </p>
      {action ? (
        <CodeAction
          key={action}
          action={action}
          onCancel={() => {
            setLeft(action);
            setAction(null);
          }}
          onCodes={onCodes}
          onDisabled={onDisabled}
        />
      ) : (
        <div className="actions">
          <button type="button" className="button" autoFocus={left === 'codes'} onClick={() => setAction('codes')}>
            New recovery codes
          </button>
          <button type="button" className="button button-danger" autoFocus={left === 'off'} onClick={() => setAction('off')}>
            Turn off
          </button>
        </div>
      )}
    </>
  );
}

function CodeAction({ action, onCancel, onCodes, onDisabled }: {
  action: 'codes' | 'off';
  onCancel: () => void;
  onCodes: (codes: string[]) => void;
  onDisabled: () => void;
}) {
  const { update } = useAuth();
  const off = action === 'off';
  const { values, set, errors, formError, busy, form, submit } = useAuthForm({
    initial: { code: '' },
    validate: ({ code }) => ({ code: codeError(code) }),
    send: async ({ code }) => {
      if (off) {
        // Already off, by an earlier try whose reply was lost or from elsewhere: that is done too.
        const session = await api.twoFactorDisable(cleanCode(code)).catch((failure: unknown) => {
          if (isApiError(failure, 'TWO_FACTOR_NOT_ENABLED')) return api.session();
          throw failure;
        });
        onDisabled();
        update(session);
      } else onCodes((await api.newRecoveryCodes(cleanCode(code))).recoveryCodes);
    },
    // Without a reply the codes may have been replaced all the same.
    explain: (failure) =>
      !off && isApiError(failure) && (failure.status === 0 || failure.status >= 500)
        ? {
            message:
              'The new codes did not arrive, and your old ones may no longer work. Make new codes again, with a new code from your app.',
          }
        : explainCode(failure),
    words: CODE_WORDS,
  });
  useEffect(() => form.current?.querySelector('input')?.focus(), []);

  return (
    <form
      ref={form}
      className="auth-form"
      aria-label={off ? 'Turn off two-step sign-in' : 'Make new recovery codes'}
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      <p>{off ? 'Enter a code to turn two-step sign-in off.' : 'New codes replace the old ones, which stop working.'}</p>
      <FormError message={formError} />
      <CodeField
        value={values.code}
        error={errors.code}
        hint="From your authenticator app, or one of your recovery codes."
        onChange={(value) => set('code', value)}
      />
      <div className="actions">
        <button type="submit" className={`button ${off ? 'button-danger button-confirm' : 'button-primary'}`} disabled={busy} aria-busy={busy}>
          {busy ? 'Checking' : off ? 'Turn off two-step sign-in' : 'Make new codes'}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
