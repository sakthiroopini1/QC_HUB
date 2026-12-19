import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import AppLayout from './components/AppLayout';
import LoginPage from './pages/LoginPage';

// Route-based code splitting so developer users never download Recharts analytics bundles
const OverviewPage = lazy(() => import('./pages/OverviewPage'));
const DailyLogsPage = lazy(() => import('./pages/DailyLogsPage'));
const TasksDraftsPage = lazy(() => import('./pages/TasksDraftsPage'));
const TestRunsPage = lazy(() => import('./pages/TestRunsPage'));
const TestRunInspectionPage = lazy(() => import('./pages/TestRunInspectionPage'));
const BugsPage = lazy(() => import('./pages/BugsPage'));

function PageFallback() {
  return (
    <div className="py-16 text-center text-sm text-muted">Loading workspace…</div>
  );
}

function ProtectedRoutes() {
  const { session, role, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface text-sm text-muted">
        Verifying session…
      </div>
    );
  }

  if (!session || !role) {
    return <Navigate to="/login" replace />;
  }

  const isDeveloper = role === 'developer';
  const canManageTasks = role === 'admin' || role === 'qc_engineer';

  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route element={<AppLayout />}>
          {!isDeveloper && (
            <>
              <Route path="/overview" element={<OverviewPage />} />
              <Route path="/daily-logs" element={<DailyLogsPage />} />
              {canManageTasks && <Route path="/tasks" element={<TasksDraftsPage />} />}
              <Route path="/test-runs" element={<TestRunsPage />} />
              <Route path="/test-runs/:runId" element={<TestRunInspectionPage />} />
            </>
          )}
          <Route path="/bugs" element={<BugsPage />} />
          <Route
            path="*"
            element={<Navigate to={isDeveloper ? '/bugs' : '/overview'} replace />}
          />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/*" element={<ProtectedRoutes />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
