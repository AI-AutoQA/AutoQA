import { create } from 'zustand'

const STORAGE_KEY = 'accessToken'

interface AuthStore {
  accessToken: string | null
  setAccessToken: (token: string | null) => void
  clearAuth: () => void
}

function loadInitialToken(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

export const useAuthStore = create<AuthStore>((set) => ({
  accessToken: loadInitialToken(),
  setAccessToken: (token) => {
    if (token) localStorage.setItem(STORAGE_KEY, token)
    else localStorage.removeItem(STORAGE_KEY)
    set({ accessToken: token })
  },
  clearAuth: () => {
    localStorage.removeItem(STORAGE_KEY)
    set({ accessToken: null })
  },
}))
