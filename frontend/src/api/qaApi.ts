import axios from 'axios'
import { attachAuthInterceptors } from './authApi'
import type { ApiResponse } from '@/types'

export interface QaReport {
  report_id: string
  user_id: number
  summary: string
  total_scenarios: number
  success_count: number
  fail_count: number
  duration: number
  test_browser: string
  page_url: string
  created_at: string
}

export interface QaPageGraphNode {
  id: number | string
  pageId?: number
  parentId?: number | string | null
  url?: string
  title?: string
  type?: string
  status?: string
  isError?: boolean
  isWarning?: boolean
}

export interface QaPageGraphEdge {
  from: number | string
  to: number | string
}

export interface QaReportDetail {
  reportId: number
  userId: number
  targetUrl: string
  summary: string
  scenarioCount: number
  successCount: number
  failedCount: number
  totalDuration: number
  testBrowser: string
  resultJson: {
    overallStatus?: string
    highlights?: string[]
  } | null
  pageGraph: {
    nodes: QaPageGraphNode[]
    edges: QaPageGraphEdge[]
  } | null
  createdAt: string
}

export interface QaPageAnalysis {
  buttons?: number
  links?: number
  inputs?: number
  forms?: number
}

export interface QaPage {
  pageId: number
  pageUrl: string
  parseStatus: string
  screenshotUrl: string | null
  pageAnalysis: QaPageAnalysis | null
}

export interface QaReportPages {
  reportId: number
  pages: QaPage[]
}

export type QaScenarioStatus = 'DONE' | 'FAILED' | 'RUNNING' | 'PENDING' | string

export interface QaScenario {
  scenarioId: number
  scenarioName: string
  scenarioVideoUrl: string | null
  scenarioSummary: string
  scenarioStatus: QaScenarioStatus
  startedAt: string
  successStepCount: number
  failedStepCount: number
}

export interface QaPageScenarios {
  pageId: number
  scenarios: QaScenario[]
}

export interface QaScenarioDetail extends QaScenario {
  pageId: number
}

export interface QaCredentials {
  username: string
  password: string
  loginUrl?: string
}

// ============ AI-generated scenario suite (Redis) ============

export type ScenarioStepType =
  | 'goto'
  | 'click'
  | 'fill'
  | 'press'
  | 'expect'
  | 'capture'
  | 'select'
  | string

export interface ScenarioTargetRef {
  nodeId: string
}

export interface ScenarioResolution {
  preferred: string
  strict: boolean
}

export interface ScenarioExpectedSignal {
  type: string
  required?: boolean
  urlContains?: string
}

export interface ScenarioAssertion {
  matcher: string
  value: unknown
}

export interface ScenarioCapture {
  kind: string
  saveAs: string
}

export interface ScenarioStepInput {
  value?: string
  valueTemplate?: string
}

export interface ScenarioStep {
  type: ScenarioStepType
  stepId: string
  name: string
  targetRef?: ScenarioTargetRef
  resolution?: ScenarioResolution
  timeoutMs?: number
  expectedSignals?: ScenarioExpectedSignal[]
  url?: string
  input?: ScenarioStepInput
  key?: string
  assertion?: ScenarioAssertion
  capture?: ScenarioCapture
}

export interface GeneratedScenario {
  scenarioId: string
  title: string
  priority: string
  tags: string[]
  data: Record<string, unknown>
  preconditions: ScenarioStep[]
  steps: ScenarioStep[]
}

export interface ScenarioSuiteEnvironment {
  baseURL: string
  locale: string
  viewport: { width: number; height: number }
}

export interface ScenarioSuiteAnalysisContext {
  analysisJobId: string
  finalUrl: string
  pageTitle: string
}

export interface ScenarioSuiteMeta {
  suiteId: string
  title: string
  description: string
  analysisContext: ScenarioSuiteAnalysisContext
  environment: ScenarioSuiteEnvironment
  defaults: {
    executionPolicy?: Record<string, unknown>
    safety?: Record<string, unknown>
  }
  job_id: string
  model_used: string
  fallback: boolean
  scenario_count: number
}

// Redis hash key: qa:scenarios:{reportId}
//   - field "meta"      → ScenarioSuiteMeta (suite metadata)
//   - field "scenarios" → GeneratedScenario[]
// Backend returns them combined as { meta, scenarios }.
export interface GeneratedScenarioSuite {
  meta: ScenarioSuiteMeta
  scenarios: GeneratedScenario[]
}

export interface QaStartRequest {
  page_url: string
  user_prompt?: string
  credentials?: QaCredentials
}

export interface QaStartResponse {
  report_id: string
  page_url: string
  status: string
  created_at: string
}

export type QaTestBrowser = 'chromium' | 'firefox' | 'webkit'

export interface QaExecuteRequest {
  report_id: string
  test_browser?: QaTestBrowser
}

export interface QaExecuteResponse {
  status: string
  report_id: string
  test_browser: string
}

export type QaStepStatus = 'SUCCESS' | 'FAILED' | 'RUNNING' | 'SKIPPED' | string
export type QaStepType = 'NAVIGATE' | 'INPUT' | 'CLICK' | 'WAIT' | 'ASSERT' | string

export interface QaStep {
  stepId: string
  stepName: string
  stepType: QaStepType
  status: QaStepStatus
  log: string
  imageUrl: string | null
  startedAt: string
}

export interface QaScenarioSteps {
  scenarioId: number
  steps: QaStep[]
}

export interface QaStepDetail extends QaStep {
  scenarioId: number
}

const qaClient = axios.create({
  baseURL: '/api/qa',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(qaClient)

export const qaApi = {
  start: (body: QaStartRequest) =>
    qaClient
      .post<ApiResponse<QaStartResponse>>('/start', body)
      .then((r) => r.data.data),

  execute: (body: QaExecuteRequest) =>
    qaClient
      .post<ApiResponse<QaExecuteResponse>>('/execute', body)
      .then((r) => r.data.data),

  cancel: (reportId: string) =>
    qaClient
      .post<ApiResponse<null>>('/cancel', { report_id: reportId })
      .then((r) => r.data),

  getReports: () =>
    qaClient.get<ApiResponse<QaReport[]>>('/reports').then((r) => r.data.data),

  getReport: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<QaReportDetail>>(`/reports/${reportId}`)
      .then((r) => r.data.data),

  getReportPages: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<QaReportPages>>(`/reports/${reportId}/pages`)
      .then((r) => r.data.data),

  getPageScenarios: (pageId: string | number) =>
    qaClient
      .get<ApiResponse<QaPageScenarios>>(`/pages/${pageId}/scenarios`)
      .then((r) => r.data.data),

  getScenario: (scenarioId: string | number) =>
    qaClient
      .get<ApiResponse<QaScenarioDetail>>(`/scenarios/${scenarioId}`)
      .then((r) => r.data.data),

  getScenarioSteps: (scenarioId: string | number) =>
    qaClient
      .get<ApiResponse<QaScenarioSteps>>(`/scenarios/${scenarioId}/steps`)
      .then((r) => r.data.data),

  getStep: (stepId: string) =>
    qaClient
      .get<ApiResponse<QaStepDetail>>(`/steps/${stepId}`)
      .then((r) => r.data.data),

  // 검토 단계 — Redis에 보관된 AI 생성 시나리오 목록 조회
  getScenariosPreview: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<GeneratedScenarioSuite>>(
        `/reports/${reportId}/scenarios-preview`,
      )
      .then((r) => r.data.data),
}
