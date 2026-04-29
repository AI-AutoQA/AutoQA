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

const SEEN_ONBOARDING_KEY = 'autoqa.seen-onboarding'

function RootRedirect() {
  let seen = false
  try {
    seen = localStorage.getItem(SEEN_ONBOARDING_KEY) === '1'
  } catch {
    // localStorage may be disabled — fall back to login
    seen = true
  }
  return <Navigate to={seen ? '/login' : '/onboarding'} replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <BackgroundCanvas />
      <Routes>
        {/* Root — first visit → onboarding, otherwise → login */}
        <Route path="/" element={<RootRedirect />} />

        {/* Onboarding (standalone, no layout wrapper) */}
        <Route path="/onboarding" element={<OnboardingPage />} />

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
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  )
}