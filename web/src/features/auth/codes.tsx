/** A code from an authenticator app, or a recovery code in its place. */
import { isApiError } from '../../api/client.ts';
import type { LimitWords } from '../../lib/limits.ts';
import { Field } from './AuthForm.tsx';

export const CODE_WORDS: LimitWords = { TOO_MANY_ATTEMPTS: 'Too many wrong codes.' };

export const explainCode = (failure: unknown) =>
  isApiError(failure, 'INVALID_CODE') ? { errors: { code: 'That code is not right. Each code works only once.' } } : null;

/** Apps and people write codes with spaces. */
export const cleanCode = (code: string) => code.replace(/\s+/g, '');

export const codeError = (code: string) => (cleanCode(code) ? undefined : 'Enter the code.');

export function CodeField({ value, error, hint, digits, onChange }: {
  value: string;
  error: string | undefined;
  hint: string;
  /** Only the six digits will do, so a number pad is offered. */
  digits?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field
      id="code"
      label="Code"
      type="text"
      inputMode={digits ? 'numeric' : 'text'}
      autoComplete="one-time-code"
      autoCapitalize="none"
      spellCheck={false}
      maxLength={64}
      hint={hint}
      value={value}
      error={error}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
