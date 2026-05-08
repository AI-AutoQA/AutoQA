import { create } from 'zustand'

const STORAGE_KEY = 'accessToken'
const USERNAME_KEY = 'username'

interface AuthStore {
  accessToken: string | null
  username: string | null
  setAccessToken: (token: string | null) => void
  setUsername: (username: string | null) => void
  clearAuth: () => void
}

function loadFromStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const useAuthStore = create<AuthStore>((set) => ({
  accessToken: loadFromStorage(STORAGE_KEY),
  username: loadFromStorage(USERNAME_KEY),
  setAccessToken: (token) => {
    if (token) localStorage.setItem(STORAGE_KEY, token)
    else localStorage.removeItem(STORAGE_KEY)
    set({ accessToken: token })
  },
  setUsername: (username) => {
    if (username) localStorage.setItem(USERNAME_KEY, username)
    else localStorage.removeItem(USERNAME_KEY)
    set({ username })
  },
  clearAuth: () => {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem(USERNAME_KEY)
    set({ accessToken: null, username: null })
  },
}))
