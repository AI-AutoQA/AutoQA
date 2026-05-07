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
}
