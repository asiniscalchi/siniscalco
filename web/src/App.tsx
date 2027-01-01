import { Navigate, Route, Routes } from "react-router-dom";

import { AppShell } from "./components/AppShell";
import {
  ActivityPage,
  AccountDetailPage,
  AccountNewPage,
  AccountsListPage,
  AssetsPage,
  PortfolioPage,
  SettingsPage,
  SpendingPage,
  TodosPage,
} from "./pages";

function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/portfolio" replace />} />
      <Route element={<AppShell />}>
        <Route path="/portfolio" element={<PortfolioPage />} />
        <Route path="/cash-flow" element={<SpendingPage />} />
        <Route path="/spending" element={<Navigate to="/cash-flow" replace />} />
        <Route path="/todos" element={<TodosPage />} />
        <Route path="/accounts" element={<AccountsListPage />} />
        <Route path="/accounts/new" element={<AccountNewPage />} />
        <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
        <Route path="/assets" element={<AssetsPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}

export default App;
