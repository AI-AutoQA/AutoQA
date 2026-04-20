import { Link, useLocation } from 'react-router-dom'

interface Props {
  children: React.ReactNode
}

export default function Layout({ children }: Props) {
  const { pathname } = useLocation()

  function navClass(to: string) {
    return `text-sm font-medium px-3 py-1.5 rounded-md transition-colors ${
      pathname === to
        ? 'text-sky-600 bg-sky-50'
        : 'text-gray-500 hover:text-gray-800 hover:bg-gray-100'
    }`
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <header className="bg-white border-b border-gray-200 sticky top-0 z-10">
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-1.5">
            <span className="text-sky-600 font-bold text-lg tracking-tight">AutoQA</span>
          </Link>
          <nav className="flex items-center gap-1">
            <Link to="/" className={navClass('/')}>
              분석 시작
            </Link>
            <Link to="/history" className={navClass('/history')}>
              히스토리
            </Link>
          </nav>
        </div>
      </header>
      <main className="max-w-4xl mx-auto px-4 py-8">{children}</main>
    </div>
  )
}
