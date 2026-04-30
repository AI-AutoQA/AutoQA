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

const qaClient = axios.create({
  baseURL: '/api/qa',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(qaClient)

export const qaApi = {
  getReports: () =>
    qaClient.get<ApiResponse<QaReport[]>>('/reports').then((r) => r.data.data),
}
