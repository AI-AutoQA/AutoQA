import client from './client'
import type { ApiResponse, TestJob, TestResult } from '@/types'

export const jobApi = {
  create: (data: { projectId: number; testType?: string; scenarioPrompt?: string }) =>
    client.post<ApiResponse<TestJob>>('/jobs', data).then((r) => r.data.data),

  getById: (id: number) =>
    client.get<ApiResponse<TestJob>>(`/jobs/${id}`).then((r) => r.data.data),

  getByProject: (projectId: number) =>
    client
      .get<ApiResponse<TestJob[]>>('/jobs', { params: { projectId } })
      .then((r) => r.data.data),

  getResult: (jobId: number) =>
    client
      .get<ApiResponse<TestResult>>(`/results/jobs/${jobId}`)
      .then((r) => r.data.data),
}
