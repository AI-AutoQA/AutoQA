import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import BackgroundCanvas from '@/components/BackgroundCanvas'
import AuthLayout from '@/components/layout/AuthLayout'
import AppLayout from '@/components/layout/AppLayout'
import OnboardingPage from '@/pages/OnboardingPage'
import LoginPage from '@/pages/auth/LoginPage'
import SignupPage from '@/pages/auth/SignupPage'
import AccountRecoveryPage from '@/pages/auth/AccountRecoveryPage'
import MainPage from '@/pages/MainPage'
import AnalysisPage from '@/pages/AnalysisPage'
import QAScenarioPage from '@/pages/QAScenarioPage'
import QAProgressPage from '@/pages/QAProgressPage'
import QAResultPage from '@/pages/QAResultPage'
import { useAuthStore } from '@/store/authStore'

function RootGate() {
  const hasToken = !!useAuthStore((s) => s.accessToken)
  if (hasToken) return <Navigate to="/main" replace />
  return <OnboardingPage />
}

export default function App() {
  return (
    <BrowserRouter>
      <BackgroundCanvas />
      <Routes>
        {/* Root — token이 있으면 /main, 없으면 onboarding */}
        <Route path="/" element={<RootGate />} />

        {/* Auth routes */}
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-id" element={<AccountRecoveryPage />} />
          <Route path="/forgot-password" element={<AccountRecoveryPage />} />
        </Route>

        {/* App routes */}
        <Route element={<AppLayout />}>
          <Route path="/main" element={<MainPage />} />
          <Route path="/analysis" element={<AnalysisPage />} />
          <Route path="/qa/scenario" element={<QAScenarioPage />} />
          <Route path="/qa/progress/:jobId" element={<QAProgressPage />} />
          <Route path="/qa/result/:jobId" element={<QAResultPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}