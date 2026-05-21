import type { ReactElement } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom'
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
import { REPORT_ID_KEY } from '@/api/qaWs'

function RootGate() {
  const hasToken = !!useAuthStore((s) => s.accessToken)
  if (hasToken) return <Navigate to="/main" replace />
  return <OnboardingPage />
}

// 분석 시작 없이 /analysis · /qa/scenario 로 직접 진입하는 것을 차단.
// MainPage에서 qaApi.start 성공 시 REPORT_ID_KEY를 sessionStorage에 심고
// 다음 페이지로 이동하므로, 키가 없으면 정상 동선이 아니다.
function RequireActiveReport({ children }: { children: ReactElement }) {
  const hasActive =
    typeof window !== 'undefined' && !!sessionStorage.getItem(REPORT_ID_KEY)
  if (!hasActive) return <Navigate to="/main" replace />
  return children
}

// /qa/progress/:jobId 는 현재 활성 reportId 와 URL jobId 가 일치해야만 허용.
function RequireMatchingReport({ children }: { children: ReactElement }) {
  const { jobId } = useParams()
  const activeId =
    typeof window !== 'undefined' ? sessionStorage.getItem(REPORT_ID_KEY) : null
  const hasProgressCache =
    typeof window !== 'undefined' &&
    !!jobId &&
    !!sessionStorage.getItem(`autoqa.progress.${jobId}`)

  if (jobId && activeId !== jobId && hasProgressCache) {
    sessionStorage.setItem(REPORT_ID_KEY, jobId)
  }

  if ((!activeId || activeId !== jobId) && !hasProgressCache) {
    return <Navigate to="/main" replace />
  }
  return children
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
          <Route
            path="/analysis"
            element={
              <RequireActiveReport>
                <AnalysisPage />
              </RequireActiveReport>
            }
          />
          <Route
            path="/qa/scenario"
            element={
              <RequireActiveReport>
                <QAScenarioPage />
              </RequireActiveReport>
            }
          />
          <Route
            path="/qa/progress/:jobId"
            element={
              <RequireMatchingReport>
                <QAProgressPage />
              </RequireMatchingReport>
            }
          />
          <Route path="/qa/result/:jobId" element={<QAResultPage />} />
        </Route>

        {/* Fallback */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
