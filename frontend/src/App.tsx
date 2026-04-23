import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import AuthLayout from '@/components/layout/AuthLayout'
import AppLayout from '@/components/layout/AppLayout'
import LoginPage from '@/pages/auth/LoginPage'
import SignupPage from '@/pages/auth/SignupPage'
import ForgotPasswordPage from '@/pages/auth/ForgotPasswordPage'
import ForgotIdPage from '@/pages/auth/ForgotIdPage'
import MainPage from '@/pages/MainPage'
import AnalysisPage from '@/pages/AnalysisPage'
import QAScenarioPage from '@/pages/QAScenarioPage'
import QAProgressPage from '@/pages/QAProgressPage'
import QAResultPage from '@/pages/QAResultPage'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Root redirect */}
        <Route path="/" element={<Navigate to="/login" replace />} />

        {/* Auth routes */}
        <Route element={<AuthLayout />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/forgot-id" element={<ForgotIdPage />} />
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
