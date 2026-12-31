import { useState } from 'react';
import type { AuthUser } from '../../../../shared/contract.ts';
import { api } from '../../api/index.ts';
import { Done, Field, FormError, nameError, useAuthForm } from '../auth/AuthForm.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';

export function NameForm({ user }: { user: AuthUser }) {
  const { update } = useAuth();
  /** Counts saves, so that each one is announced. */
  const [saved, setSaved] = useState(0);
  const { values, set, errors, formError, busy, form, submit, reset } = useAuthForm({
    initial: { name: user.name },
    validate: ({ name }) => ({ name: nameError(name.trim()) }),
    send: async ({ name }) => {
      setSaved(0);
      const session = await api.updateAccount({ name: name.trim() });
      update(session);
      reset();
      set('name', session.user?.name ?? name.trim());
      setSaved((n) => n + 1);
    },
  });

  return (
    <>
      {saved > 0 && <Done key={saved}>Your name was saved.</Done>}
      <form ref={form} className="auth-form" onSubmit={(event) => void submit(event)} noValidate>
        <FormError message={formError} />
        <Field
          id="name"
          label="Name"
          type="text"
          autoComplete="name"
          value={values.name}
          error={errors.name}
          onChange={(event) => {
            setSaved(0);
            set('name', event.target.value);
          }}
        />
        <button type="submit" className="button" disabled={busy} aria-busy={busy}>
          {busy ? 'Saving' : 'Save name'}
        </button>
      </form>
    </>
  );
}
