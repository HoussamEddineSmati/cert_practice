import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider.tsx';
import { authPath } from '../features/auth/paths.ts';
import { VerifyBanner } from '../features/auth/resend.tsx';
import { useSignOut } from '../features/auth/useSignOut.tsx';
import { useTheme } from '../lib/theme.ts';
import { CapMark } from './CapMark.tsx';
import { Icon } from './Icon.tsx';

const LINKS: { to: string; label: string; only?: 'signed-out' | 'signed-in' | 'admin' }[] = [
  { to: '/certifications', label: 'Exams Library' },
  // Sections of the landing page, offered to someone who has not signed in.
  { to: '/#practice-tests', label: 'Practice Tests', only: 'signed-out' },
  { to: '/#features', label: 'Performance Analytics', only: 'signed-out' },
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
  const { pathname, search, hash, key } = useLocation();
  const { user, emailEnabled } = useAuth();
  const signOut = useSignOut();
  // Not on the two pages where verifying is what is being done.
  const unverified = emailEnabled && user && !user.emailVerified && pathname !== '/account' && pathname !== '/verify-email';
  const links = LINKS.filter((link) => {
    if (!link.only) return true;
    if (link.only === 'signed-out') return !user;
    return !!user && (link.only !== 'admin' || user.isAdmin);
  });
  // Moving between sign-in and sign-up keeps where the person was heading.
  const next = pathname === '/login' || pathname === '/signup' ? new URLSearchParams(search).get('next') : null;
  const [open, setOpen] = useState(false);
  const main = useRef<HTMLElement>(null);
  const previous = useRef(pathname);
  // Mounted by a move within the app: from an exam, which has no frame, or on signing in or out.
  const arriving = useRef(useNavigationType() !== 'POP');

  // A layout effect: focus has to move before the new page can be used. An ordinary effect runs a frame
  // later, and takes the focus back from someone who has already gone to a field.
  useLayoutEffect(() => {
    setOpen(false);
    const section = hash ? document.getElementById(hash.slice(1)) : null;
    if (section) {
      // A link to part of a page: the router does not scroll there by itself.
      section.focus({ preventScroll: true });
      section.scrollIntoView?.();
    } else if (previous.current !== pathname || (arriving.current && !main.current?.contains(document.activeElement))) {
      window.scrollTo?.(0, 0);
      main.current?.focus({ preventScroll: true });
    }
    arriving.current = false;
    previous.current = pathname;
    // `key` changes on every navigation, so the same link followed twice works twice.
  }, [pathname, hash, key]);

  // Glass mounted by this route gets its lensing (Chromium only; a no-op elsewhere).
  useEffect(() => {
    (window as { LiquidGlassRefraction?: { refresh: () => void } }).LiquidGlassRefraction?.refresh();
  }, [pathname, hash, key]);

  // Already on the landing page, the logo changes no path, so nothing else would scroll.
  // A click that opens another tab leaves this one where it is.
  const backToTop = (event: MouseEvent) => {
    if (pathname === '/' && !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) window.scrollTo?.(0, 0);
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar nav" data-refract="0.8">
        <div className="nav-inner">
          <Link to="/" className="wordmark" aria-label="ChampionCert, home" onClick={backToTop}>
            <CapMark />
            <span>
              Champion<span className="wordmark-accent">Cert</span>
            </span>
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
            <div className="nav-main">
              {links.map((link) =>
                link.to.includes('#') ? (
                  // Not a NavLink: it would call every section of the landing page the current page.
                  // The menu takes room above the page: it has to be closed before the section is scrolled to.
                  <Link key={link.to} to={link.to} onClick={() => setOpen(false)}>
                    {link.label}
                  </Link>
                ) : (
                  <NavLink key={link.to} to={link.to}>
                    {link.label}
                  </NavLink>
                ),
              )}
            </div>
            <div className="nav-account">
              {user ? (
                <>
                  <span className="nav-user" title={`${user.name} (${user.email})`}>
                    <span className="sr-only">Signed in as </span>
                    <bdi>{user.name}</bdi>
                  </span>
                  <NavLink to="/account">Account</NavLink>
                  <button type="button" onClick={signOut.start} disabled={signOut.busy}>
                    {signOut.busy ? 'Signing out' : 'Sign out'}
                  </button>
                </>
              ) : (
                <>
                  <NavLink to={authPath('/login', next)} className="nav-signin">
                    Sign In
                  </NavLink>
                  {/* The page's one primary on the landing page; elsewhere each page has its own. */}
                  <NavLink to="/sample" className={`nav-cta button${pathname === '/' ? ' button-primary' : ''}`}>
                    Start Free Practice
                  </NavLink>
                </>
              )}
            </div>
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <main id="main" ref={main} tabIndex={-1} className="main">
        {unverified && <VerifyBanner email={user.email} />}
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
