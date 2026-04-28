import { Outlet } from 'react-router-dom'

export default function AuthLayout() {
  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-[rgba(140,205,255,0.12)] mb-4 shadow-btn-primary">
            <svg
              className="w-7 h-7 text-white"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
              />
            </svg>
          </div>
          <h1 className="brand-wordmark text-3xl">
            <span className="auto">Auto</span>
            <span className="qa">QA</span>
          </h1>
          <p className="text-sm text-ink-mute mt-2 tracking-wide">자동화 QA 플랫폼</p>
        </div>

        <div className="glass p-8">
          <Outlet />
        </div>
      </div>
    </div>
  )
}
