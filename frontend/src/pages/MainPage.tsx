import { Link } from 'react-router-dom'
import Card from '@/components/common/Card'

const quickActions = [
  {
    title: 'QA 시나리오 생성',
    description: '새로운 QA 시나리오를 작성하고 테스트를 시작합니다.',
    icon: (
      <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
      </svg>
    ),
    to: '/qa/scenario',
    linkClass:
      'bg-[rgba(140,205,255,0.12)] hover:bg-[rgba(140,205,255,0.2)] text-white shadow-btn-primary hover:shadow-btn-primary-hover',
  },
  {
    title: '분석 결과 보기',
    description: '이전 QA 분석 결과와 리포트를 확인합니다.',
    icon: (
      <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
      </svg>
    ),
    to: '/analysis',
    linkClass:
      'bg-transparent hover:bg-[rgba(140,205,255,0.08)] text-white shadow-btn hover:shadow-btn-hover',
  },
]

export default function MainPage() {
  return (
    <div className="page-container">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white">대시보드</h1>
        <p className="text-ink-mute mt-1">AutoQA에 오신 것을 환영합니다.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-8">
        {quickActions.map(({ title, description, icon, to, linkClass }) => (
          <Card key={to} className="transition-shadow duration-200">
            <div className="flex flex-col gap-4">
              <div className="w-10 h-10 rounded-lg bg-[rgba(140,205,255,0.12)] text-accent flex items-center justify-center shadow-[inset_0_0_0_1px_rgba(180,220,255,0.3),0_0_18px_rgba(140,205,255,0.2)]">
                {icon}
              </div>
              <div>
                <h3 className="font-semibold text-white">{title}</h3>
                <p className="text-sm text-ink-mute mt-1">{description}</p>
              </div>
              <Link
                to={to}
                className={`self-start inline-flex items-center px-4 py-2 rounded-xl text-sm font-bold transition-all duration-200 ${linkClass}`}
              >
                시작하기
              </Link>
            </div>
          </Card>
        ))}
      </div>

      <Card>
        <Card.Header>
          <h2 className="font-semibold text-white">최근 QA 활동</h2>
        </Card.Header>
        <Card.Body>
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <svg
              className="w-12 h-12 text-ink-mute mb-3"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
              />
            </svg>
            <p className="text-ink-mute text-sm">아직 진행된 QA가 없습니다.</p>
            <Link
              to="/qa/scenario"
              className="text-accent text-sm font-medium mt-2 hover:text-white hover:underline transition-colors"
            >
              첫 번째 QA 시작하기
            </Link>
          </div>
        </Card.Body>
      </Card>
    </div>
  )
}
