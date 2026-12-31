/** What the account forms share. */
import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { isApiError } from '../../api/client.ts';
import { errorMessage, Notice } from '../../components/States.tsx';
import { limitMessage, type LimitWords } from '../../lib/limits.ts';
import { CookiesBlockedError, useAuth } from './AuthProvider.tsx';
import { safeNext } from './paths.ts';

type Errors<F extends string> = Partial<Record<F, string>>;

export function emailError(email: string): string | undefined {
  if (!email) return 'Enter your email address.';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email address.';
  return undefined;
}

const NAME_MAX = 80;

export function nameError(name: string): string | undefined {
  if (!name) return 'Enter your name.';
  return name.length > NAME_MAX ? `Use ${NAME_MAX} characters or fewer.` : undefined;
}

export const PASSWORD_MIN = 10;
const PASSWORD_MAX = 200;

/** A password being chosen. Spaces are part of it: it is never trimmed. */
export function passwordError(password: string): string | undefined {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  return password.length > PASSWORD_MAX ? `Use ${PASSWORD_MAX} characters or fewer.` : undefined;
}

/** The server's details name a field by its path. */
function fieldErrors<F extends string>(failure: unknown, fields: F[]): Errors<F> {
  if (!isApiError(failure, 'VALIDATION') || !Array.isArray(failure.details)) return {};
  const found: Errors<F> = {};
  for (const detail of failure.details as { path?: unknown; message?: unknown }[]) {
    const name = String(detail?.path).split(/[./]/).pop();
    const field = fields.find((f) => f === name);
    if (field && typeof detail.message === 'string') found[field] ??= detail.message;
  }
  return found;
}

export function useAuthForm<F extends string>(options: {
  initial: Record<F, string>;
  validate: (values: Record<F, string>) => Record<F, string | undefined>;
  /** What follows success is the page's to do. A form that stays on screen calls `reset`. */
  send: (values: Record<F, string>) => Promise<unknown>;
  /** A refusal that only this form knows how to word. */
  explain?: (failure: unknown) => { errors?: Errors<F>; message?: string } | null;
  words?: LimitWords;
}) {
  const [values, setValues] = useState(options.initial);
  const [errors, setErrors] = useState<Errors<F>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(0);
  /** Counts refusals: each one moves focus to what needs attention. */
  const [refusals, setRefusals] = useState(0);
  const inFlight = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!refusals) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]')?.focus();
  }, [refusals]);

  const refuse = (found: Errors<F>, message = '') => {
    setErrors(found);
    setFormError(message);
    setRefusals((n) => n + 1);
  };

  const set = (field: F, value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  /** Empties the form and lets it be sent again. */
  const reset = () => {
    setValues(options.initial);
    inFlight.current = false;
    setBusy(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    setTried((n) => n + 1);
    const fields = Object.keys(values) as F[];
    const checked = options.validate(values);
    if (fields.some((field) => checked[field])) return refuse(checked as Errors<F>);

    inFlight.current = true;
    setBusy(true);
    setErrors({});
    setFormError('');
    try {
      // On success the whole page moves on, so the form stays pending until then.
      await options.send(values);
      return;
    } catch (failure) {
      const own = options.explain?.(failure);
      const named = fieldErrors(failure, fields);
      if (own) refuse(own.errors ?? {}, own.message);
      else if (Object.keys(named).length) refuse(named);
      else {
        const message =
          failure instanceof CookiesBlockedError ? failure.message : (limitMessage(failure, options.words) ?? errorMessage(failure));
        refuse({}, message);
      }
    }
    inFlight.current = false;
    setBusy(false);
  };

  return { values, set, errors, formError, busy, tried: tried > 0, form, submit, reset };
}

/** News that replaced what had the focus, or that answers a button: focus moves to it, and it is read out. */
export function Done({ children }: { children: ReactNode }) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    region.current?.focus();
  }, []);
  return (
    <div ref={region} role="status" tabIndex={-1}>
      <Notice tone="success">{children}</Notice>
    </div>
  );
}

export function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" tabIndex={-1}>
      <Notice tone="error">{message}</Notice>
    </div>
  );
}

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  /** Sits beside the input. */
  action?: ReactNode;
}

export function Field({ id, label, error, hint, action, ...input }: FieldProps) {
  const help = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-control">
        <input
          id={id}
          name={id}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={help ? `${id}-help` : undefined}
          {...input}
        />
        {action}
      </div>
      {help && (
        <span id={`${id}-help`} className={`helper${error ? ' is-error' : ''}`}>
          {help}
        </span>
      )}
    </div>
  );
}

export function PasswordField({
  id = 'password',
  label = 'Password',
  ...props
}: Omit<FieldProps, 'id' | 'label' | 'type' | 'action'> & { id?: string; label?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      id={id}
      label={label}
      type={shown ? 'text' : 'password'}
      autoCapitalize="none"
      spellCheck={false}
      action={
        <button
          type="button"
          className="button"
          aria-controls={id}
          aria-label={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          onClick={() => setShown((value) => !value)}
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      }
    />
  );
}

/** Google's sign-in button: their colours, their mark, their words. A navigation, not a request. */
export function GoogleSignIn() {
  const { googleEnabled } = useAuth();
  const [params] = useSearchParams();
  if (!googleEnabled) return null;
  return (
    <>
      <a className="google-button" href={`/api/auth/google/start?next=${encodeURIComponent(safeNext(params.get('next')))}`}>
        <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
        </svg>
        <span>Continue with Google</span>
      </a>
      <p className="auth-or">or</p>
    </>
  );
}
