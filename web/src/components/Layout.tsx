import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { authPath } from '../features/auth/paths.ts';
import { useSignOut } from '../features/auth/useSignOut.tsx';
import { useTheme } from '../lib/theme.ts';
import { Icon } from './Icon.tsx';

const LINKS: { to: string; label: string; only?: 'signed-in' | 'admin' }[] = [
  { to: '/certifications', label: 'Certifications' },
  { to: '/dashboard', label: 'Dashboard', only: 'signed-in' },
  { to: '/history', label: 'History', only: 'signed-in' },
  { to: '/admin', label: 'Question bank', only: 'admin' },
];

export function ThemeToggle() {
  const [theme, toggle] = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button type="button" className="icon-button" onClick={toggle} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
    </button>
  );
}

export function Layout() {
  const { pathname, search } = useLocation();
  const { user } = useAuth();
  const signOut = useSignOut();
  const links = LINKS.filter((link) => !link.only || (user && (link.only !== 'admin' || user.isAdmin)));
  // Moving between sign-in and sign-up keeps where the person was heading.
  const next = pathname === '/login' || pathname === '/signup' ? new URLSearchParams(search).get('next') : null;
  const [open, setOpen] = useState(false);
  const main = useRef<HTMLElement>(null);
  const previous = useRef(pathname);

  useEffect(() => {
    setOpen(false);
    if (previous.current !== pathname) {
      previous.current = pathname;
      window.scrollTo?.(0, 0);
      main.current?.focus({ preventScroll: true });
    }
    // Glass mounted by this route gets its lensing (Chromium only; a no-op elsewhere).
    (window as { LiquidGlassRefraction?: { refresh: () => void } }).LiquidGlassRefraction?.refresh();
  }, [pathname]);

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar nav glass glass-text" data-refract="0.8">
        <div className="nav-inner">
          <Link to="/" className="wordmark" aria-label="Azure practice exams, home">
            <span className="wordmark-mark" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>Azure practice</span>
          </Link>
          <button
            type="button"
            className="icon-button nav-menu"
            aria-expanded={open}
            aria-controls="nav-links"
            aria-label="Menu"
            onClick={() => setOpen((value) => !value)}
          >
            <Icon name={open ? 'cross' : 'menu'} />
          </button>
          <nav id="nav-links" className={`nav-links${open ? ' is-open' : ''}`} aria-label="Main">
            {links.map((link) => (
              <NavLink key={link.to} to={link.to}>
                {link.label}
              </NavLink>
            ))}
            <div className="nav-account">
              {user ? (
                <>
                  <span className="nav-user" title={`${user.name} (${user.email})`}>
                    <span className="sr-only">Signed in as </span>
                    <bdi>{user.name}</bdi>
                  </span>
                  <button type="button" onClick={signOut.start} disabled={signOut.busy}>
                    {signOut.busy ? 'Signing out' : 'Sign out'}
                  </button>
                </>
              ) : (
                <>
                  <NavLink to={authPath('/login', next)}>Sign in</NavLink>
                  <NavLink to={authPath('/signup', next)}>Sign up</NavLink>
                </>
              )}
            </div>
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <main id="main" ref={main} tabIndex={-1} className="main">
        <Outlet />
      </main>
      <footer className="footer">
        <div className="footer-inner">
          <p>
            An independent study tool. Not affiliated with, endorsed by or sponsored by Microsoft. Microsoft and Azure
            are trademarks of the Microsoft group of companies.
          </p>
          <p>Practice scores do not predict or guarantee a result on a real exam.</p>
        </div>
      </footer>
      {signOut.dialog}
    </div>
  );
}
