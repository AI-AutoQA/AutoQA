import axios, { AxiosInstance, InternalAxiosRequestConfig } from 'axios'
import type { ApiResponse } from '@/types'
import { useAuthStore } from '@/store/authStore'

export interface SignupRequest {
  username: string
  password: string
  confirmPassword: string
  email: string
  token: string
}

export interface AccessTokenData {
  accessToken: string
}

export interface EmailVerifyConfirmData {
  token: string
}

export interface UsernameRecoveryData {
  username: string
}

export interface PasswordResetRequest {
  username: string
  email: string
  token: string
}

const AUTH_SKIP_REISSUE = /\/(login|logout|signup|reissue)/

async function rawReissueCall(): Promise<string> {
  const res = await axios.post<ApiResponse<AccessTokenData>>(
    '/api/auth/reissue',
    null,
    { withCredentials: true },
  )
  const token = res.data?.data?.accessToken
  if (!token) throw new Error('토큰 재발급에 실패했습니다.')
  return token
}

let refreshPromise: Promise<string> | null = null

export function attachAuthInterceptors(client: AxiosInstance) {
  client.interceptors.request.use((config) => {
    const token = useAuthStore.getState().accessToken
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  })

  client.interceptors.response.use(
    (response) => response,
    async (error) => {
      const config = error.config as
        | (InternalAxiosRequestConfig & { _retry?: boolean })
        | undefined
      const status = error.response?.status
      const backendMessage = error.response?.data?.message
      const currentToken = useAuthStore.getState().accessToken

      // 백엔드 spec: 401 + message === 'NEED_REISSUE' 일 때만 access token 재발급.
       // 그 외 401 은 일반 인증 실패라 reissue 하면 안 됨 (잘못된 비번 등).
      const shouldTryReissue =
        status === 401 &&
        backendMessage === 'NEED_REISSUE' &&
        config &&
        !config._retry &&
        !!currentToken &&
        !AUTH_SKIP_REISSUE.test(config.url ?? '')

      if (!shouldTryReissue) {
        return Promise.reject(
          new Error(backendMessage || error.message || 'Unknown error'),
        )
      }

      config._retry = true
      try {
        if (!refreshPromise) {
          refreshPromise = rawReissueCall().finally(() => {
            refreshPromise = null
          })
        }
        const newToken = await refreshPromise
        useAuthStore.getState().setAccessToken(newToken)
        if (config.headers) config.headers.Authorization = `Bearer ${newToken}`
        return client.request(config)
      } catch {
        useAuthStore.getState().clearAuth()
        return Promise.reject(
          new Error(backendMessage || '세션이 만료되었습니다. 다시 로그인해주세요.'),
        )
      }
    },
  )
}

const authClient = axios.create({
  baseURL: '/api/auth',
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
})

attachAuthInterceptors(authClient)

export const authApi = {
  login: (username: string, password: string) =>
    authClient
      .post<ApiResponse<AccessTokenData>>('/login', { username, password })
      .then((r) => r.data.data),

  logout: () =>
    authClient.post<ApiResponse<null>>('/logout').then((r) => r.data),

  reissue: () => rawReissueCall(),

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
      .get<ApiResponse<null>>(
        `/signup/username/${encodeURIComponent(username)}/available`,
      )
      .then((r) => r.data),

  signup: (data: SignupRequest) =>
    authClient
      .post<ApiResponse<AccessTokenData | null>>('/signup', data)
      .then((r) => r.data.data),

  requestIdRecoveryEmailVerification: (email: string) =>
    authClient
      .post<ApiResponse<null>>(
        '/account-recovery/username/email-verifications',
        { email },
      )
      .then((r) => r.data),

  confirmIdRecoveryEmailVerification: (email: string, code: string) =>
    authClient
      .post<ApiResponse<EmailVerifyConfirmData>>(
        '/account-recovery/username/email-verifications/confirm',
        { email, code },
      )
      .then((r) => r.data.data),

  recoverUsername: (email: string, token: string) =>
    authClient
      .post<ApiResponse<UsernameRecoveryData>>('/account-recovery/username', {
        email,
        token,
      })
      .then((r) => r.data.data),

  requestPasswordEmailVerification: (email: string) =>
    authClient
      .post<ApiResponse<null>>(
        '/account-recovery/password/email-verifications',
        { email },
      )
      .then((r) => r.data),

  confirmPasswordEmailVerification: (email: string, code: string) =>
    authClient
      .post<ApiResponse<EmailVerifyConfirmData>>(
        '/account-recovery/password/email-verifications/confirm',
        { email, code },
      )
      .then((r) => r.data.data),

  resetPassword: (data: PasswordResetRequest) =>
    authClient
      .post<ApiResponse<null>>('/account-recovery/password/reset', data)
      .then((r) => r.data),
}
