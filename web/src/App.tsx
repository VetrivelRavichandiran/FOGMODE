import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './lib/auth';
import { AppLayout } from './components/AppLayout';
import { Landing } from './pages/Landing';
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Dashboard } from './pages/Dashboard';
import { NewJourney } from './pages/NewJourney';
import { TrainSearchPage } from './pages/Search';
import { LiveJourneyPage } from './pages/LiveJourney';
import { RiskAnalysisPage } from './pages/RiskAnalysis';
import { AlternativesPage } from './pages/Alternatives';
import { NotificationsPage } from './pages/Notifications';
import { HistoryPage } from './pages/History';
import { SettingsPage } from './pages/Settings';
import AIAssistantPage from './pages/AIAssistant';
import { AdminPage } from './pages/Admin';
import { NotFoundPage } from './pages/NotFound';

function RequireAuth() {
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  return <Outlet />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          <Route path="/app" element={<Dashboard />} />
          <Route path="/journeys/new" element={<NewJourney />} />
          <Route path="/journeys/:id" element={<LiveJourneyPage />} />
          <Route path="/journeys/:id/analysis" element={<RiskAnalysisPage />} />
          <Route path="/journeys/:id/alternatives" element={<AlternativesPage />} />
          <Route path="/search" element={<TrainSearchPage />} />
          <Route path="/alerts" element={<NotificationsPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/ai" element={<AIAssistantPage />} />
          <Route path="/admin" element={<AdminPage />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
