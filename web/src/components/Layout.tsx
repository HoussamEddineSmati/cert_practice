import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useTheme } from '../lib/theme.ts';
import { Icon } from './Icon.tsx';

const LINKS = [
  { to: '/certifications', label: 'Certifications' },
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/history', label: 'History' },
  { to: '/admin', label: 'Question bank' },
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
  const { pathname } = useLocation();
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
            {LINKS.map((link) => (
              <NavLink key={link.to} to={link.to}>
                {link.label}
              </NavLink>
            ))}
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
    </div>
  );
}
