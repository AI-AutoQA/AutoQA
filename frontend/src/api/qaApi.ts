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
  /** 단위: 밀리초(ms) */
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
  /** 단위: 밀리초(ms) */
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

// ============ Scenario review (Redis) ============

export type StepViewType =
  | 'goto'
  | 'click'
  | 'fill'
  | 'press'
  | 'select'
  | 'check'
  | 'uncheck'
  | 'waitFor'
  | 'scrollToElement'
  | 'scroll'
  | 'expect'
  | 'capture'
  | string

export interface StepView {
  type: StepViewType
  url?: string
  value?: string
  key?: string
  matcher?: string
  kind?: string
}

export interface ScenarioItem {
  scenarioId: string
  title: string
  stepCount: number
  steps: StepView[]
  // GMS 자연어 가공 결과 — descriptionsReady === true 일 때만 채워진다.
  // failed > 0 케이스에서는 일부 시나리오만 null 일 수도 있다.
  summary?: string | null
  stepDescriptions?: string[] | null
}

export interface ScenarioListResponse {
  reportId: string
  status: string
  scenarioCount: number
  scenarios: ScenarioItem[]
  // 자연어 가공 완료 여부 — false 면 summary/stepDescriptions 가 비어있다.
  descriptionsReady?: boolean
}

// ============ Pipeline state snapshot (Redis) ============

export type PipelineStatus =
  | 'PAGE_ANALYZING'
  | 'SCENARIO_GENERATING'
  | 'READY_TO_EXECUTE'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | string

// /pipeline-state 의 analysis_pages 항목 — Redis에 누적된 분석 페이지.
// 프론트는 직접 사용하지 않고, 동일 데이터를 WebSocket replay로 받아 처리한다.
// (디버깅/검증용 타입 정의)
export interface PipelineAnalysisPage {
  pageIndex: number
  url: string
  path?: string
  title?: string
  status?: string
  screenshotPresignedUrl?: string
  discoveredFrom?: {
    pageIndex: number
    url?: string
    path?: string
  }
}

export interface PipelineStateResponse {
  report_id: string
  user_id: number
  page_url: string
  brief_s3_url?: string | null
  summary_s3_url?: string | null
  analysis_s3_url?: string | null
  suite_s3_url?: string | null
  result_s3_url?: string | null
  status: PipelineStatus
  detail_stage?: string | null
  detail_message?: string | null
  detail_source?: 'backend' | 'backend-execute' | 'ai' | 'playwright' | string
  detail_order?: number | null
  failure_reason?: string | null
  created_at: string
  detail_updated_at?: string | null
  // 분석 진행 중 그래프 복원용 — 실제 그래프 생성은 WS replay가 담당.
  analysis_pages?: PipelineAnalysisPage[]
  page_graph?: {
    summary?: Record<string, unknown>
    graph?: Record<string, unknown>
    failures?: unknown[]
  }
}

export interface ScenarioDeleteResponse {
  scenarioId: string
  status: 'DELETED' | string
  remainingCount: number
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
      .get<ApiResponse<ScenarioListResponse>>(
        `/reports/${reportId}/scenarios-preview`,
      )
      .then((r) => r.data.data),

  // 검토 단계 — 시나리오 1건 삭제
  deleteScenario: (reportId: string | number, scenarioId: string) =>
    qaClient
      .delete<ApiResponse<ScenarioDeleteResponse>>(
        `/reports/${reportId}/scenarios/${encodeURIComponent(scenarioId)}`,
      )
      .then((r) => r.data.data),

  // WS로 놓친 초기/이전 진행 상태를 Redis 스냅샷에서 복구 (읽기 전용)
  getPipelineState: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<PipelineStateResponse>>(
        `/reports/${reportId}/pipeline-state`,
      )
      .then((r) => r.data.data),
}
