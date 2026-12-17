import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { useHealthStatus } from './hooks/useHealthStatus';
import { AppLayout } from './layouts/AppLayout';
import { DashboardPage } from './pages/DashboardPage';
import { DictionaryPage } from './pages/DictionaryPage';
import { HistoryPage } from './pages/HistoryPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { PracticePage } from './pages/PracticePage';
import { RecognitionPage } from './pages/RecognitionPage';
import { SettingsPage } from './pages/SettingsPage';

export function AppRoutes() {
  const { health, refreshHealth } = useHealthStatus();

  return (
    <Routes>
      <Route element={<AppLayout health={health} onRefreshHealth={refreshHealth} />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/recognition" element={<RecognitionPage />} />
        <Route path="/practice" element={<PracticePage />} />
        <Route path="/dictionary" element={<DictionaryPage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
