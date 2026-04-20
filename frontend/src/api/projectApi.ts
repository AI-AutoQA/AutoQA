import client from './client'
import type { ApiResponse, Project } from '@/types'

export const projectApi = {
  list: () =>
    client.get<ApiResponse<Project[]>>('/projects').then((r) => r.data.data),

  getById: (id: number) =>
    client.get<ApiResponse<Project>>(`/projects/${id}`).then((r) => r.data.data),

  create: (data: { name: string; baseUrl: string; description?: string }) =>
    client.post<ApiResponse<Project>>('/projects', data).then((r) => r.data.data),
}
