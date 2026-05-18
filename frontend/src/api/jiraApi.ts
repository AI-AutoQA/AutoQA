import axios from 'axios'
import type { ApiResponse } from '@/types'
import { attachAuthInterceptors } from './authApi'

export interface JiraConfig {
  base_url: string | null
  email: string | null
  api_token: string | null
  default_project_key: string | null
  default_issue_type: string | null
}

const jiraClient = axios.create({
  baseURL: '/api/v1',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(jiraClient)

export const jiraApi = {
  getConfig: () =>
    jiraClient
      .get<ApiResponse<JiraConfig>>('/jira/config')
      .then((r) => r.data.data),
}
