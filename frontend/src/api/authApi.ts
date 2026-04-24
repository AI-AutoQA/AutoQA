import axios from 'axios'
import type { ApiResponse } from '@/types'

const authClient = axios.create({
  baseURL: '/api/auth',
  headers: {
    'Content-Type': 'application/json',
  },
})

authClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const message =
      error.response?.data?.message || error.message || 'Unknown error'
    return Promise.reject(new Error(message))
  },
)

export interface SignupRequest {
  username: string
  password: string
  confirmPassword: string
  email: string
  token: string
}

export interface SignupResponseData {
  accessToken: string
}

export interface EmailVerifyConfirmData {
  token: string
}

export const authApi = {
  requestEmailVerification: (email: string) =>
    authClient
      .post<ApiResponse<null>>('/signup/email-verifications', { email })
      .then((r) => r.data),

  confirmEmailVerification: (email: string, code: string) =>
    authClient
      .post<ApiResponse<EmailVerifyConfirmData>>(
        '/signup/email-verifications/confirm',
        { email, code },
      )
      .then((r) => r.data.data),

  checkUsername: (username: string) =>
    authClient
      .post<ApiResponse<null>>('/signup/check-username', { username })
      .then((r) => r.data),

  signup: (data: SignupRequest) =>
    authClient
      .post<ApiResponse<SignupResponseData | null>>('/signup', data)
      .then((r) => r.data.data),
}
