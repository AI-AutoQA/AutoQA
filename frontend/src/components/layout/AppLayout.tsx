import { useEffect, useRef, useState } from 'react'
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { authApi } from '@/api/authApi'
import { useAuthStore } from '@/store/authStore'
import BrandLogo from '@/components/BrandLogo'
import PasswordChangeModal from '@/components/PasswordChangeModal'

export default function AppLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const accessToken = useAuthStore((s) => s.accessToken)
  const clearAuth = useAuthStore((s) => s.clearAuth)
  const username = useAuthStore((s) => s.username)

  if (!accessToken) {
    return <Navigate to="/" replace />
  }
  const [loggingOut, setLoggingOut] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const handleLogout = async () => {
    if (loggingOut) return
    setMenuOpen(false)
    setLoggingOut(true)
    try {
      await authApi.logout()
    } catch {
      // 서버 실패여도 로컬 세션은 정리
    } finally {
      clearAuth()
      setLoggingOut(false)
      navigate('/')
    }
  }

  const handleOpenPasswordModal = () => {
    setMenuOpen(false)
    setPasswordModalOpen(true)
  }
  const hideBrandLogo = location.pathname === '/main'

  return (
    <div className="relative min-h-screen">
      {/* Fixed brand — top-left */}
      {!hideBrandLogo && (
        <div className="fixed left-8 top-7 z-50 max-md:left-4 max-md:top-4">
          <BrandLogo to="/main" size={28} />
        </div>
      )}

      {/* Fixed profile badge — top-right */}
      <div ref={menuRef} className="fixed right-8 top-5 z-50 max-md:right-4 max-md:top-3">
        <button
          type="button"
          onClick={() => setMenuOpen((o) => !o)}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title="계정"
          className={[
            'flex h-12 w-12 items-center justify-center rounded-full border-0 text-white transition-all duration-200',
            'backdrop-blur-[6px] backdrop-saturate-[1.2]',
            'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.22),inset_0_1px_0_rgba(255,255,255,0.45),inset_8px_0_18px_-8px_rgba(180,220,255,0.28),inset_-8px_0_18px_-8px_rgba(180,220,255,0.28),0_6px_18px_rgba(0,10,40,0.4)]',
            'hover:bg-[rgba(140,205,255,0.12)]',
            'hover:shadow-[inset_0_0_0_1px_rgba(180,220,255,0.55),inset_0_1px_0_rgba(255,255,255,0.6),inset_12px_0_24px_-12px_rgba(180,220,255,0.4),inset_-12px_0_24px_-12px_rgba(180,220,255,0.4),0_0_24px_rgba(140,205,255,0.3),0_6px_20px_rgba(0,10,40,0.5)]',
            'active:scale-[0.96]',
          ].join(' ')}
        >
          <svg viewBox="0 0 24 24" fill="none" className="h-6 w-6" aria-hidden>
            <circle cx="12" cy="9" r="3.5" stroke="currentColor" strokeWidth="2" />
            <path
              d="M5 19.5C5 16.5 8 14.5 12 14.5C16 14.5 19 16.5 19 19.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>

        {/* Dropdown menu */}
        <div
          role="menu"
          className={[
            'absolute right-0 top-[calc(100%+12px)] w-60 rounded-[18px] p-2 origin-top-right',
            'backdrop-blur-[16px] backdrop-saturate-[1.4]',
            'bg-[rgba(8,14,30,0.85)]',
            'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_1px_0_rgba(255,255,255,0.4),0_20px_50px_rgba(0,5,20,0.6),0_0_0_1px_rgba(0,0,0,0.4)]',
            'transition-all duration-200',
            menuOpen
              ? 'opacity-100 scale-100 translate-y-0 pointer-events-auto'
              : 'opacity-0 scale-[0.96] -translate-y-2 pointer-events-none',
          ].join(' ')}
        >
          <div className="px-3.5 pb-3 pt-3.5">
            <div className="font-display text-lg font-bold tracking-[-0.01em] text-white">계정</div>
            <div className="mt-0.5 truncate text-[13px] font-medium text-ink-mute" title={username ?? ''}>
              {username ?? '로그인 사용자'}
            </div>
          </div>
          <div className="my-1 h-px bg-white/[0.08]" />
          <button
            type="button"
            role="menuitem"
            onClick={handleOpenPasswordModal}
            className="flex w-full items-center gap-3 rounded-[10px] border-0 bg-transparent px-3.5 py-3 text-left text-[15px] font-semibold tracking-[0.01em] text-[rgba(230,240,255,0.92)] transition-colors duration-200 hover:bg-[rgba(140,205,255,0.1)] hover:text-white"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5 shrink-0" aria-hidden>
              <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path
                d="M8 11V7C8 4.5 10 3 12 3C14 3 16 4.5 16 7V11"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <circle cx="12" cy="15.5" r="1.2" fill="currentColor" />
            </svg>
            <span>비밀번호 수정</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={handleLogout}
            disabled={loggingOut}
            className="flex w-full items-center gap-3 rounded-[10px] border-0 bg-transparent px-3.5 py-3 text-left text-[15px] font-semibold tracking-[0.01em] text-[#fda4af] transition-colors duration-200 hover:bg-[rgba(244,63,94,0.1)] hover:text-[#ff8fa3] disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5 shrink-0" aria-hidden>
              <path
                d="M9 5H6C4.9 5 4 5.9 4 7V17C4 18.1 4.9 19 6 19H9"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <path
                d="M14 16L19 12L14 8"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <line
                x1="10"
                y1="12"
                x2="19"
                y2="12"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
            <span>{loggingOut ? '로그아웃 중…' : '로그아웃'}</span>
          </button>
        </div>
      </div>

      {/* Page content — leave room for fixed top bar */}
      <main className="relative z-10 min-h-screen px-36 pt-20 max-md:px-6">
        <Outlet />
      </main>

      <PasswordChangeModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
      />
    </div>
  )
}
