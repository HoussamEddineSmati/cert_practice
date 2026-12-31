/** The frame of the pages reached around signing in, and the one for a link that cannot be used. */
import { useEffect, useRef, type ReactNode } from 'react';

export function AuthPage({ title, intro, focus = false, children }: {
  title: string;
  intro?: string;
  /** The page took the place of something just sent, so its heading is read out. */
  focus?: boolean;
  children: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    <div className="page auth">
      <header className="page-head">
        <h1 ref={heading} tabIndex={focus ? -1 : undefined}>
          {title}
        </h1>
        {intro && <p>{intro}</p>}
      </header>
      <div className="auth-card card">{children}</div>
    </div>
  );
}

/** Missing, broken, used and expired links all end here. `children` offers the way to a new one. */
export function BadLink({ focus, children }: { focus: boolean; children: ReactNode }) {
  return (
    <AuthPage title="This link does not work" intro="It may be incomplete, already used or too old." focus={focus}>
      {children}
    </AuthPage>
  );
}
