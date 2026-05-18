import axios from 'axios'
import type { ApiResponse } from '@/types'
import { attachAuthInterceptors } from './authApi'

// ─── Settings (계정 등록) ────────────────────────────────────
export interface JiraSettingsBody {
  email: string
  api_token: string
}

// ─── Single issue ────────────────────────────────────────────
// 보고서 첫 발급이면 3필드 필수, 같은 보고서 다음 시나리오면 {}.
// email/api_token 은 절대 여기로 보내지 않음 (PUT /jira-settings 로 분리).
export interface JiraIssueReportFields {
  base_url: string
  project_key: string
  issue_type?: string
}
export type JiraIssueBody = JiraIssueReportFields | Record<string, never>

export interface JiraIssueResult {
  key: string
  id: string | null // 기존 idempotent 반환이면 null
  url: string
}

// ─── Bulk issue ──────────────────────────────────────────────
export interface JiraBulkBody {
  scenario_ids?: number[]
  base_url?: string
  project_key?: string
  issue_type?: string
}

export interface JiraBulkTriggerResult {
  job_id: string
  total: number
  ws_topic: string
  status_url: string
}

export type JiraBulkScenarioStatus = 'SUCCESS' | 'SKIPPED' | 'FAILED' | string

export interface JiraBulkScenarioResult {
  scenario_id: number
  status: JiraBulkScenarioStatus
  key: string | null
  url: string | null
  error: string | null
}

export interface JiraBulkJobStatus {
  job_id: string
  status: 'RUNNING' | 'COMPLETED' | string
  total: number
  done: number
  success_count: number
  skipped_count: number
  failed_count: number
  results: JiraBulkScenarioResult[]
}

// ─── 400 메시지로 케이스 판별 ────────────────────────────────
// 'NEED_SETTINGS'      — PUT /jira-settings 로 email/api_token 등록 필요
// 'NEED_REPORT_FIELDS' — 보고서 첫 발급, base_url/project_key 필요
// 'unknown'            — 그 외 (사용자에게 메시지 그대로 노출)
export type JiraCase = 'NEED_SETTINGS' | 'NEED_REPORT_FIELDS' | 'unknown'

export function detectJiraCase(message: string | undefined | null): JiraCase {
  if (!message) return 'unknown'
  const m = message
  if (
    m.includes('Jira 연동 필요') ||
    /jira-settings/i.test(m) ||
    /api_token/i.test(m)
  ) {
    return 'NEED_SETTINGS'
  }
  if (
    m.includes('첫 발급') ||
    /base_url/i.test(m) ||
    /project_key/i.test(m)
  ) {
    return 'NEED_REPORT_FIELDS'
  }
  return 'unknown'
}

const jiraClient = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(jiraClient)

export const jiraApi = {
  /** Atlassian 계정 (email + api_token) 등록. 이미 등록된 사용자가 부르면 400. */
  updateSettings: (body: JiraSettingsBody) =>
    jiraClient
      .put<ApiResponse<null>>('/users/me/jira-settings', body)
      .then((r) => r.data),

  /** 단건 발급. 200 응답의 data.id === null 이면 기존 idempotent 반환. */
  issueScenario: (scenarioId: number | string, body: JiraIssueBody = {}) =>
    jiraClient
      .post<ApiResponse<JiraIssueResult>>(
        `/qa/scenarios/${scenarioId}/jira-issue`,
        body,
      )
      .then((r) => r.data.data),

  /** 일괄 발급 트리거. 202 + job_id 반환. 실제 발급은 폴링/WS 로 추적. */
  issueBulk: (reportId: string | number, body: JiraBulkBody = {}) =>
    jiraClient
      .post<ApiResponse<JiraBulkTriggerResult>>(
        `/qa/reports/${reportId}/jira-issues-bulk`,
        body,
      )
      .then((r) => r.data.data),

  /** 일괄 발급 job 상태 폴링. 404 면 만료(1h TTL) 또는 invalid jobId. */
  getBulkJobStatus: (jobId: string) =>
    jiraClient
      .get<ApiResponse<JiraBulkJobStatus>>(`/qa/jira-bulk-jobs/${jobId}`)
      .then((r) => r.data.data),
}
