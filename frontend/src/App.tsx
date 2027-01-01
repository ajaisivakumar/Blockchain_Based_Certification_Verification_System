import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DashboardLayout } from './layouts/DashboardLayout';
import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { RegisterCertificatesPage } from './pages/RegisterCertificatesPage';
import { ProcessingHistoryPage } from './pages/ProcessingHistoryPage';
import { VerifyCertificatePage } from './pages/VerifyCertificatePage';
import { VerificationHistoryPage } from './pages/VerificationHistoryPage';
import { AdaptiveBatchingPage } from './pages/AdaptiveBatchingPage';
import { MerkleTreeExplorerPage } from './pages/MerkleTreeExplorerPage';
import { PhdagExplorerPage } from './pages/PhdagExplorerPage';
import { BlockchainRecordsPage } from './pages/BlockchainRecordsPage';
import { PerformanceAnalysisPage } from './pages/PerformanceAnalysisPage';
import { SettingsPage } from './pages/SettingsPage';

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
        Loading session...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />

          {/* Public QR verification landing & PDF upload verifier */}
          <Route path="/verify" element={<DashboardLayout />}>
            <Route index element={<VerifyCertificatePage />} />
            <Route path=":certificateId" element={<VerifyCertificatePage />} />
          </Route>

          <Route
            path="/"
            element={
              <ProtectedRoute>
                <DashboardLayout />
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="register" element={<RegisterCertificatesPage />} />
            <Route path="history/processing" element={<ProcessingHistoryPage />} />
            <Route path="history/verification" element={<VerificationHistoryPage />} />
            <Route path="research/batching" element={<AdaptiveBatchingPage />} />
            <Route path="research/merkle" element={<MerkleTreeExplorerPage />} />
            <Route path="research/phdag" element={<PhdagExplorerPage />} />
            <Route path="research/blockchain" element={<BlockchainRecordsPage />} />
            <Route path="research/performance" element={<PerformanceAnalysisPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
};

export default App;
