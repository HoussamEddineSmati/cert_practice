import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.tsx';
import { PageViews } from './monitoring/analytics.tsx';
import { AccountPage } from './features/account/AccountPage.tsx';
import { AdminPage } from './features/admin/AdminPage.tsx';
import { AuthProvider, useAuth } from './features/auth/AuthProvider.tsx';
import { ForgotPasswordPage } from './features/auth/ForgotPasswordPage.tsx';
import { GuestOnly, RequireAdmin, RequireAuth } from './features/auth/guards.tsx';
import { LoginPage } from './features/auth/LoginPage.tsx';
import { ResetPasswordPage } from './features/auth/ResetPasswordPage.tsx';
import { SignupPage } from './features/auth/SignupPage.tsx';
import { VerifyEmailPage } from './features/auth/VerifyEmailPage.tsx';
import { CatalogPage } from './features/catalog/CatalogPage.tsx';
import { CertificationPage } from './features/config/CertificationPage.tsx';
import { DashboardPage } from './features/dashboard/DashboardPage.tsx';
import { ExamPage } from './features/exam/ExamPage.tsx';
import { HistoryPage } from './features/history/HistoryPage.tsx';
import { LandingPage } from './features/landing/LandingPage.tsx';
import { NotFoundPage } from './features/NotFoundPage.tsx';
import { PlanPage } from './features/plans/PlanPage.tsx';
import { UnsubscribePage } from './features/plans/UnsubscribePage.tsx';
import { ResultPage } from './features/result/ResultPage.tsx';
import { ReviewPage } from './features/result/ReviewPage.tsx';
import { SampleIndexPage } from './features/sample/SampleIndexPage.tsx';
import { SamplePage } from './features/sample/SamplePage.tsx';

export function App() {
  return (
    <AuthProvider>
      {/* Left out of every build but the hosted production one. */}
      {__ANALYTICS__ && <PageViews />}
      <Screens />
    </AuthProvider>
  );
}

function Screens() {
  const { user } = useAuth();
  return (
    // Keyed by account, so that nothing one has loaded or typed is left on screen for the next.
    <Routes key={user?.id ?? 'guest'}>
      {/* The exam screen has its own header and command bar, and no site chrome. */}
      <Route element={<RequireAuth />}>
        <Route path="/exam/:id" element={<ExamPage />} />
      </Route>
      <Route element={<Layout />}>
        <Route index element={<LandingPage />} />
        <Route path="/certifications" element={<CatalogPage />} />
        <Route path="/certifications/:code" element={<CertificationPage />} />
        <Route path="/sample" element={<SampleIndexPage />} />
        <Route path="/sample/:code" element={<SamplePage />} />
        <Route element={<GuestOnly />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
        </Route>
        {/* Open to anyone: an emailed link may be followed signed in or not. */}
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/unsubscribe" element={<UnsubscribePage />} />
        <Route element={<RequireAuth />}>
          <Route path="/account" element={<AccountPage />} />
          <Route path="/exam/:id/result" element={<ResultPage />} />
          <Route path="/exam/:id/review" element={<ReviewPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/plans/:code" element={<PlanPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route element={<RequireAdmin />}>
            <Route path="/admin" element={<AdminPage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
