import { useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { useTitle } from '../../lib/useTitle.ts';
import { useAuth } from './AuthProvider.tsx';
import { authPath, safeNext } from './paths.ts';
import { StepUp, TwoStepConfirm } from './TwoStepConfirm.tsx';

export function RequireAuth() {
  const { user, leftFrom } = useAuth();
  const { pathname, search } = useLocation();
  if (user) return <Outlet />;
  return <Navigate to={authPath('/login', leftFrom === pathname ? null : pathname + search)} replace />;
}

/** The sign-in and sign-up pages: someone signed in goes on to where they were heading. */
export function GuestOnly() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  return user ? <Navigate to={safeNext(params.get('next'))} replace /> : <Outlet />;
}

/** The server enforces this; the page only says so plainly. */
export function RequireAdmin() {
  const { user } = useAuth();
  const needed = !!user && user.twoFactor.enabled && !user.twoFactor.confirmed;
  /** The pages have been on screen: from then on they stay, whatever becomes of the confirmation. */
  const [opened, setOpened] = useState(false);
  if (!user?.isAdmin) return <NoAccess />;
  if (!needed && !opened) setOpened(true);
  const { available } = user.twoFactor;
  // At the same address, so that what was asked for is shown once the code is in.
  if (needed && !opened) return <TwoStepConfirm available={available} />;
  return (
    <StepUp needed={needed} available={available}>
      <Outlet />
    </StepUp>
  );
}

function NoAccess() {
  useTitle('No access');
  return (
    <div className="page">
      <div className="state">
        <h1>No access</h1>
        <p>The question bank is for administrators. Your account is not one.</p>
        <Link to="/dashboard" className="button button-primary">
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}
