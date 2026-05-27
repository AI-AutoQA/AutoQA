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

// playwright buildMetrics 출력 형태와 동일.
// 실행 계층 태그(@smoke / @regression / @baseline 등) 는 tierCoverage 로,
// 그 외 기능 태그(@cart / @search 등) 는 featureCoverage 로 분리되어 옴.
// 태그가 없는 시나리오는 'untagged' 로 묶임.
export interface FeatureCoverage {
  tag: string
  label?: string
  total: number
  passed: number
  passRate: number | null
}

export interface QaMetrics {
  passRate?: number | null
  flakyRate?: number | null
  healthScore?: number | null
  featureCoverage?: FeatureCoverage[]
  tierCoverage?: FeatureCoverage[]
  errorDistribution?: { code?: string; errorCode?: string; count: number }[]
}

export interface QaReportDetail {
  // 백엔드는 "rpt-001" 같은 문자열 ID 도 사용한다. number/string 둘 다 허용.
  reportId: number | string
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
  metrics: QaMetrics | null
  pageGraph: {
    nodes: QaPageGraphNode[]
    edges: QaPageGraphEdge[]
  } | null
  jiraBaseUrl: string | null
  jiraProjectKey: string | null
  jiraIssueType: string | null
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

// 백엔드 enum 은 PASSED (ScenarioStatus.java), mock/legacy 는 DONE 사용 — 둘 다 성공으로 취급
export type QaScenarioStatus = 'DONE' | 'PASSED' | 'FAILED' | 'RUNNING' | 'PENDING' | string

export interface QaScenario {
  scenarioId: number
  scenarioName: string
  scenarioVideoUrl: string | null
  scenarioSummary: string
  // 실패/부분 실패 시나리오에 대해 백엔드 GMS가 생성한 한 문단 개선안.
  recommendation: string | null
  scenarioStatus: QaScenarioStatus
  startedAt: string
  successStepCount: number
  failedStepCount: number
  // playwright의 ERROR_CODES 키를 그대로 사용 — { timeout: 1, target_not_found: 2, ... }
  errorClassification: Record<string, number> | null
  // AI 가 시나리오마다 1~3개 부여하는 태그. 예: ['@smoke', '@cart'].
  // 실행 계층(@smoke 등) 과 기능(@cart 등) 이 섞여 있고, 빈 배열일 수도 있음.
  tags: string[]
  // 이미 Jira 발급된 시나리오면 issue key (예: 'AUTO-142'). 미발급은 null.
  jiraIssueKey: string | null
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

export function toDisplayScenarioText(value: string | null | undefined): string {
  return (value ?? '').replace(/회원가입 실패 검증/g, '회원가입 검증')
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

// 백엔드 enum 은 PASSED (StepStatus.java), mock/legacy 는 SUCCESS 사용 — 둘 다 성공으로 취급
export type QaStepStatus = 'SUCCESS' | 'PASSED' | 'FAILED' | 'RUNNING' | 'SKIPPED' | string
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

// ============ 응답 정규화 ============
// 백엔드가 snake_case 와 camelCase 를 섞어 보내므로, 프론트 타입(camelCase)에
// 맞춰 한 곳에서 통일한다. JSON 문자열로 들어온 graph/result_json 도 객체로 풀어준다.
function parseJsonField<T>(v: unknown): T | null {
  if (v == null) return null
  if (typeof v === 'object') return v as T
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T
    } catch {
      return null
    }
  }
  return null
}

interface RawReportDetail {
  reportId?: number
  report_id?: number | string
  userId?: number
  user_id?: number
  targetUrl?: string
  target_url?: string
  page_url?: string
  summary?: string
  scenarioCount?: number
  scenario_count?: number
  total_scenarios?: number
  successCount?: number
  success_count?: number
  failedCount?: number
  failed_count?: number
  fail_count?: number
  totalDuration?: number
  total_duration?: number
  duration?: number
  testBrowser?: string
  test_browser?: string
  resultJson?: unknown
  result_json?: unknown
  report_json?: unknown
  metrics?: unknown
  metrics_json?: unknown
  metricsJson?: unknown
  pageGraph?: unknown
  page_graph?: unknown
  graph?: unknown
  jiraBaseUrl?: string | null
  jira_base_url?: string | null
  jiraProjectKey?: string | null
  jira_project_key?: string | null
  jiraIssueType?: string | null
  jira_issue_type?: string | null
  createdAt?: string
  created_at?: string
}

function normalizeReportDetail(raw: RawReportDetail | null | undefined): QaReportDetail {
  const r = raw ?? {}
  // report_id 는 'rpt-001' 같은 문자열로도 옴 — 숫자로 변환되지 않으면 문자열 그대로 보존
  const rawReportId = r.reportId ?? r.report_id ?? ''
  const reportIdNum = Number(rawReportId)
  return {
    reportId: Number.isFinite(reportIdNum) && rawReportId !== '' ? reportIdNum : String(rawReportId),
    userId: Number(r.userId ?? r.user_id ?? 0),
    targetUrl: r.targetUrl ?? r.target_url ?? r.page_url ?? '',
    summary: r.summary ?? '',
    scenarioCount: r.scenarioCount ?? r.scenario_count ?? r.total_scenarios ?? 0,
    successCount: r.successCount ?? r.success_count ?? 0,
    failedCount: r.failedCount ?? r.failed_count ?? r.fail_count ?? 0,
    totalDuration: r.totalDuration ?? r.total_duration ?? r.duration ?? 0,
    testBrowser: r.testBrowser ?? r.test_browser ?? '',
    resultJson: parseJsonField(r.resultJson ?? r.result_json ?? r.report_json),
    metrics: parseJsonField<QaMetrics>(r.metrics ?? r.metricsJson ?? r.metrics_json),
    pageGraph: parseJsonField(r.pageGraph ?? r.page_graph ?? r.graph),
    jiraBaseUrl: r.jiraBaseUrl ?? r.jira_base_url ?? null,
    jiraProjectKey: r.jiraProjectKey ?? r.jira_project_key ?? null,
    jiraIssueType: r.jiraIssueType ?? r.jira_issue_type ?? null,
    createdAt: r.createdAt ?? r.created_at ?? '',
  }
}

interface RawPage {
  pageId?: number
  page_id?: number
  pageUrl?: string
  page_url?: string
  parseStatus?: string
  parse_status?: string
  // 백엔드 PageItem 에서는 그냥 'status' 키로 옴
  status?: string
  screenshotUrl?: string | null
  screenshot_url?: string | null
  // 백엔드 PageItem 에서는 'image_url' 키 — 이미 잡지만 PageItem 명세상 image_url
  imageUrl?: string | null
  image_url?: string | null
  pageAnalysis?: QaPageAnalysis | null
  page_analysis?: QaPageAnalysis | null
  // 백엔드 PageItem 에서는 'page_report' (JSON 문자열) 로 옴
  pageReport?: unknown
  page_report?: unknown
}

function normalizePage(raw: RawPage): QaPage {
  return {
    pageId: Number(raw.pageId ?? raw.page_id ?? 0),
    pageUrl: raw.pageUrl ?? raw.page_url ?? '',
    parseStatus: raw.parseStatus ?? raw.parse_status ?? raw.status ?? '',
    screenshotUrl:
      raw.screenshotUrl ?? raw.screenshot_url ?? raw.imageUrl ?? raw.image_url ?? null,
    pageAnalysis:
      raw.pageAnalysis ??
      raw.page_analysis ??
      parseJsonField<QaPageAnalysis>(raw.pageReport ?? raw.page_report),
  }
}

function normalizeReportPages(
  reportId: string | number,
  raw: unknown,
): QaReportPages {
  if (Array.isArray(raw)) {
    return { reportId: Number(reportId) || 0, pages: raw.map(normalizePage) }
  }
  const obj = (raw ?? {}) as { reportId?: number; report_id?: number; pages?: RawPage[] }
  return {
    reportId: Number(obj.reportId ?? obj.report_id ?? reportId) || 0,
    pages: (obj.pages ?? []).map(normalizePage),
  }
}

interface RawScenario {
  scenarioId?: number
  scenario_id?: number
  scenarioName?: string
  scenario_name?: string
  scenarioVideoUrl?: string | null
  scenario_video_url?: string | null
  // 백엔드 ScenarioResponse 는 'video_url' 키
  videoUrl?: string | null
  video_url?: string | null
  scenarioSummary?: string
  scenario_summary?: string
  // 백엔드 ScenarioResponse 는 'summary' 키
  summary?: string
  recommendation?: string | null
  scenarioStatus?: string
  scenario_status?: string
  // 백엔드 ScenarioResponse 는 'status' 키
  status?: string
  startedAt?: string
  started_at?: string
  // 백엔드 ScenarioResponse 는 'created_at' 키
  createdAt?: string
  created_at?: string
  successStepCount?: number
  success_step_count?: number
  // 백엔드 ScenarioResponse 는 'success_count' 키
  successCount?: number
  success_count?: number
  failedStepCount?: number
  failed_step_count?: number
  // 백엔드 ScenarioResponse 는 'fail_count' 키
  failCount?: number
  fail_count?: number
  pageId?: number
  page_id?: number
  // 백엔드는 객체(error_classification) 와 JSON 문자열(error_classification_json) 두 키로 내림
  errorClassification?: unknown
  error_classification?: unknown
  errorClassificationJson?: unknown
  error_classification_json?: unknown
  // tags 도 동일 — JsonNode(tags) 와 JSON 문자열(tags_json) 두 키로 내림
  tags?: unknown
  tagsJson?: unknown
  tags_json?: unknown
  jiraIssueKey?: string | null
  jira_issue_key?: string | null
}

function normalizeErrorClassification(raw: RawScenario): Record<string, number> | null {
  // 백엔드가 JsonNode 필드(error_classification)를 Java bean으로 잘못 직렬화하는 케이스가 있어
  // {containerNode: true, object: true, ...} 같은 가짜 키가 섞여 오기도 한다.
  // 원본인 _json 문자열 필드를 우선 사용하고, 숫자 값만 허용해서 boolean → 1 coercion 차단.
  const candidates = [
    raw.errorClassificationJson,
    raw.error_classification_json,
    raw.errorClassification,
    raw.error_classification,
  ]
  for (const c of candidates) {
    const parsed = parseJsonField<Record<string, unknown>>(c)
    if (!parsed || typeof parsed !== 'object') continue
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'number') continue
      if (Number.isFinite(v) && v > 0) out[k] = v
    }
    if (Object.keys(out).length > 0) return out
  }
  return null
}

function normalizeTags(raw: RawScenario): string[] {
  // 백엔드가 객체(tags) 와 JSON 문자열(tags_json) 둘 다 내림. 문자열 배열만 통과시킴.
  const candidates = [raw.tags, raw.tagsJson, raw.tags_json]
  for (const c of candidates) {
    if (Array.isArray(c)) {
      const arr = c.filter((t): t is string => typeof t === 'string' && t.length > 0)
      if (arr.length > 0) return arr
      if (c.length === 0) return []
    }
    const parsed = parseJsonField<unknown>(c)
    if (Array.isArray(parsed)) {
      return parsed.filter((t): t is string => typeof t === 'string' && t.length > 0)
    }
  }
  return []
}

function normalizeScenario(raw: RawScenario): QaScenario {
  return {
    scenarioId: Number(raw.scenarioId ?? raw.scenario_id ?? 0),
    scenarioName: toDisplayScenarioText(raw.scenarioName ?? raw.scenario_name ?? ''),
    scenarioVideoUrl:
      raw.scenarioVideoUrl ?? raw.scenario_video_url ?? raw.videoUrl ?? raw.video_url ?? null,
    scenarioSummary: toDisplayScenarioText(
      raw.scenarioSummary ?? raw.scenario_summary ?? raw.summary ?? '',
    ),
    recommendation: raw.recommendation?.trim() || null,
    scenarioStatus: (raw.scenarioStatus ?? raw.scenario_status ?? raw.status ?? '') as QaScenarioStatus,
    startedAt: raw.startedAt ?? raw.started_at ?? raw.createdAt ?? raw.created_at ?? '',
    successStepCount:
      raw.successStepCount ?? raw.success_step_count ?? raw.successCount ?? raw.success_count ?? 0,
    failedStepCount:
      raw.failedStepCount ?? raw.failed_step_count ?? raw.failCount ?? raw.fail_count ?? 0,
    errorClassification: normalizeErrorClassification(raw),
    tags: normalizeTags(raw),
    jiraIssueKey: raw.jiraIssueKey ?? raw.jira_issue_key ?? null,
  }
}

function normalizeScenarioItem(raw: ScenarioItem): ScenarioItem {
  return {
    ...raw,
    title: toDisplayScenarioText(raw.title),
    summary: raw.summary == null ? raw.summary : toDisplayScenarioText(raw.summary),
  }
}

function normalizeScenarioListResponse(raw: ScenarioListResponse): ScenarioListResponse {
  return {
    ...raw,
    scenarios: (raw.scenarios ?? []).map(normalizeScenarioItem),
  }
}

function normalizeScenarioDetail(raw: RawScenario): QaScenarioDetail {
  return {
    ...normalizeScenario(raw),
    pageId: Number(raw.pageId ?? raw.page_id ?? 0),
  }
}

function normalizePageScenarios(
  pageId: string | number,
  raw: unknown,
): QaPageScenarios {
  if (Array.isArray(raw)) {
    return { pageId: Number(pageId) || 0, scenarios: raw.map(normalizeScenario) }
  }
  const obj = (raw ?? {}) as { pageId?: number; page_id?: number; scenarios?: RawScenario[] }
  return {
    pageId: Number(obj.pageId ?? obj.page_id ?? pageId) || 0,
    scenarios: (obj.scenarios ?? []).map(normalizeScenario),
  }
}

interface RawStep {
  stepId?: string | number
  step_id?: string | number
  stepName?: string
  step_name?: string
  stepType?: string
  step_type?: string
  // 백엔드 StepResponse 는 'action_type' 키
  actionType?: string
  action_type?: string
  status?: string
  log?: string
  imageUrl?: string | null
  image_url?: string | null
  startedAt?: string
  started_at?: string
  // 백엔드 StepResponse 는 'created_at' 키
  createdAt?: string
  created_at?: string
  scenarioId?: number
  scenario_id?: number
}

function normalizeStep(raw: RawStep): QaStep {
  return {
    stepId: String(raw.stepId ?? raw.step_id ?? ''),
    stepName: raw.stepName ?? raw.step_name ?? '',
    stepType: (raw.stepType ?? raw.step_type ?? raw.actionType ?? raw.action_type ?? '') as QaStepType,
    status: (raw.status ?? '') as QaStepStatus,
    log: raw.log ?? '',
    imageUrl: raw.imageUrl ?? raw.image_url ?? null,
    startedAt: raw.startedAt ?? raw.started_at ?? raw.createdAt ?? raw.created_at ?? '',
  }
}

function normalizeStepDetail(raw: RawStep): QaStepDetail {
  return {
    ...normalizeStep(raw),
    scenarioId: Number(raw.scenarioId ?? raw.scenario_id ?? 0),
  }
}

function normalizeScenarioSteps(
  scenarioId: string | number,
  raw: unknown,
): QaScenarioSteps {
  if (Array.isArray(raw)) {
    return { scenarioId: Number(scenarioId) || 0, steps: raw.map(normalizeStep) }
  }
  const obj = (raw ?? {}) as { scenarioId?: number; scenario_id?: number; steps?: RawStep[] }
  return {
    scenarioId: Number(obj.scenarioId ?? obj.scenario_id ?? scenarioId) || 0,
    steps: (obj.steps ?? []).map(normalizeStep),
  }
}

export const qaApi = {
  start: (body: QaStartRequest) =>
    qaClient
      .post<ApiResponse<QaStartResponse>>('/start', body)
      .then((r) => r.data.data),

  startDemo: (demoId: string) =>
    qaClient
      .post<ApiResponse<QaStartResponse>>(`/demo/${encodeURIComponent(demoId)}/start`)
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
      .get<ApiResponse<RawReportDetail>>(`/reports/${reportId}`)
      .then((r) => normalizeReportDetail(r.data.data)),

  getReportPages: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<unknown>>(`/reports/${reportId}/pages`)
      .then((r) => normalizeReportPages(reportId, r.data.data)),

  getPageScenarios: (pageId: string | number) =>
    qaClient
      .get<ApiResponse<unknown>>(`/pages/${pageId}/scenarios`)
      .then((r) => normalizePageScenarios(pageId, r.data.data)),

  getScenario: (scenarioId: string | number) =>
    qaClient
      .get<ApiResponse<RawScenario>>(`/scenarios/${scenarioId}`)
      .then((r) => normalizeScenarioDetail(r.data.data)),

  getScenarioSteps: (scenarioId: string | number) =>
    qaClient
      .get<ApiResponse<unknown>>(`/scenarios/${scenarioId}/steps`)
      .then((r) => normalizeScenarioSteps(scenarioId, r.data.data)),

  getStep: (stepId: string) =>
    qaClient
      .get<ApiResponse<RawStep>>(`/steps/${stepId}`)
      .then((r) => normalizeStepDetail(r.data.data)),

  // 검토 단계 — Redis에 보관된 AI 생성 시나리오 목록 조회
  getScenariosPreview: (reportId: string | number) =>
    qaClient
      .get<ApiResponse<ScenarioListResponse>>(
        `/reports/${reportId}/scenarios-preview`,
      )
      .then((r) => normalizeScenarioListResponse(r.data.data)),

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
