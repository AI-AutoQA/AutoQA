import axios from 'axios'
import type { ApiResponse } from '@/types'
import { attachAuthInterceptors } from './authApi'

export interface ChangePasswordRequest {
  password: string
  newPassword: string
  confirmPassword: string
}

const userClient = axios.create({
  baseURL: '/api/user',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(userClient)

export const userApi = {
  changePassword: (data: ChangePasswordRequest) =>
    userClient
      .patch<ApiResponse<null>>('/me/password', data)
      .then((r) => r.data),
}
