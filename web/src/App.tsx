import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.tsx';
import { AdminPage } from './features/admin/AdminPage.tsx';
import { CatalogPage } from './features/catalog/CatalogPage.tsx';
import { CertificationPage } from './features/config/CertificationPage.tsx';
import { DashboardPage } from './features/dashboard/DashboardPage.tsx';
import { ExamPage } from './features/exam/ExamPage.tsx';
import { HistoryPage } from './features/history/HistoryPage.tsx';
import { LandingPage } from './features/landing/LandingPage.tsx';
import { NotFoundPage } from './features/NotFoundPage.tsx';
import { ResultPage } from './features/result/ResultPage.tsx';
import { ReviewPage } from './features/result/ReviewPage.tsx';

export function App() {
  return (
    <Routes>
      {/* The exam screen has its own header and command bar, and no site chrome. */}
      <Route path="/exam/:id" element={<ExamPage />} />
      <Route element={<Layout />}>
        <Route index element={<LandingPage />} />
        <Route path="/certifications" element={<CatalogPage />} />
        <Route path="/certifications/:code" element={<CertificationPage />} />
        <Route path="/exam/:id/result" element={<ResultPage />} />
        <Route path="/exam/:id/review" element={<ReviewPage />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
