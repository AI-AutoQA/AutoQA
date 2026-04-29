import { useNavigate } from 'react-router-dom'
import BrandLogo from '@/components/BrandLogo'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

const SEEN_KEY = 'autoqa.seen-onboarding'

const steps = [
  {
    num: '01',
    title: 'URL 입력',
    desc: '테스트하고 싶은 서비스 주소만 입력하면 됩니다. 환경별로 저장도 가능합니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"
        />
      </svg>
    ),
  },
  {
    num: '02',
    title: 'AI 시나리오 생성',
    desc: 'AI가 사이트 구조를 분석해 핵심 플로우의 테스트 시나리오를 자동으로 작성합니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z"
        />
      </svg>
    ),
  },
  {
    num: '03',
    title: '자동 실행',
    desc: 'Playwright 기반 실제 브라우저에서 시나리오가 그대로 재현되며 진행 상황을 실시간으로 확인할 수 있습니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"
        />
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
        />
      </svg>
    ),
  },
  {
    num: '04',
    title: '리포트 반환',
    desc: '통과·실패·경고 케이스와 스크린샷이 정리된 리포트를 받아 바로 공유할 수 있습니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9 17v-2a4 4 0 014-4h6m0 0l-3-3m3 3l-3 3M3 7h12a4 4 0 014 4v0"
        />
      </svg>
    ),
  },
]

const features = [
  {
    title: '자율 시나리오',
    desc: 'AI가 페이지를 탐색하며 의미 있는 플로우를 발견해 시나리오로 변환합니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.847.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.456-2.456L14.25 6l1.035-.259a3.375 3.375 0 002.456-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z"
        />
      </svg>
    ),
  },
  {
    title: '멀티 환경 관리',
    desc: '운영·스테이징·로컬 등 여러 환경의 대상을 저장하고 한 번에 비교 실행할 수 있습니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z"
        />
      </svg>
    ),
  },
  {
    title: '실시간 모니터링',
    desc: '단계별 진행 상태와 라이브 로그를 그대로 스트리밍 받아 즉시 디버깅이 가능합니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M2.25 18L9 11.25l4.306 4.306a11.95 11.95 0 015.814-5.518l2.74-1.22m0 0l-5.94-2.28m5.94 2.28l-2.28 5.94"
        />
      </svg>
    ),
  },
  {
    title: '상세 리포트',
    desc: '통과·실패·경고를 케이스별로 시각화하고 스크린샷·HAR까지 한 번에 확인합니다.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}>
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
        />
      </svg>
    ),
  },
]

const trust = [
  { num: '98.7', unit: '%', label: '탐지 정확도' },
  { num: '4', unit: '분 28초', label: '평균 분석 시간' },
  { num: '1,284', unit: '+', label: '누적 QA 세션' },
]

export default function OnboardingPage() {
  const navigate = useNavigate()

  const go = (to: string) => {
    try {
      localStorage.setItem(SEEN_KEY, '1')
    } catch {
      // storage may be disabled — ignore
    }
    navigate(to)
  }

  return (
    <div className="mx-auto flex max-w-[1400px] flex-col gap-20 px-8 py-24 max-md:gap-14 max-md:px-4 max-md:py-20">
      {/* Fixed brand top-left */}
      <div className="fixed left-8 top-7 z-50 max-md:left-4 max-md:top-4">
        <BrandLogo to="/onboarding" size={28} />
      </div>

      {/* HERO */}
      <section className="flex flex-col items-center gap-6 pt-5 text-center">
        <div className="inline-flex items-center gap-2.5 rounded-full bg-[rgba(140,205,255,0.06)] px-5 py-2.5 backdrop-blur-sm shadow-[inset_0_0_0_1px_rgba(180,220,255,0.25),inset_0_1px_0_rgba(255,255,255,0.4)]">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-300 opacity-70" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-300 shadow-[0_0_12px_rgba(134,239,172,0.7)]" />
          </span>
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft">
            Autonomous QA Platform
          </span>
        </div>

        <h1 className="m-0 text-7xl font-extrabold leading-[1.1] tracking-[-0.035em] text-white max-md:text-4xl">
          QA를 자동화하세요.
          <br />
          <span
            className="bg-gradient-to-b from-[#fde68a] to-[#fbbf24] bg-clip-text text-transparent"
            style={{
              filter:
                'drop-shadow(0 2px 4px rgba(0,10,30,0.85)) drop-shadow(0 0 24px rgba(251, 191, 36, 0.4))',
            }}
          >
            코드 한 줄도 필요 없습니다.
          </span>
        </h1>

        <p className="m-0 max-w-2xl text-xl font-medium leading-relaxed text-ink-soft max-md:text-base">
          AutoQA는 URL만 받으면 직접 페이지를 탐색하고,
          <br className="max-md:hidden" />
          시나리오를 만들고, 테스트를 실행한 뒤 리포트를 보내드립니다.
        </p>

        <div className="mt-3 flex flex-wrap justify-center gap-4">
          <Button variant="primary" size="lg" onClick={() => go('/signup')}>
            시작하기 →
          </Button>
          <Button variant="secondary" size="lg" onClick={() => go('/login')}>
            이미 계정이 있어요
          </Button>
        </div>

        {/* Trust stats */}
        <div className="mt-10 flex flex-wrap items-center justify-center gap-14 max-md:gap-6">
          {trust.map((t, idx) => (
            <div key={t.label} className="flex items-center gap-14 max-md:gap-6">
              <div className="flex flex-col items-center gap-1.5">
                <div className="font-extrabold leading-none tracking-[-0.025em] text-white text-5xl max-md:text-3xl">
                  {t.num}
                  {t.unit && (
                    <span className="ml-1 text-2xl font-semibold text-ink-dim max-md:text-lg">
                      {t.unit}
                    </span>
                  )}
                </div>
                <div className="text-xs font-semibold tracking-[0.1em] text-ink-mute">
                  {t.label}
                </div>
              </div>
              {idx < trust.length - 1 && (
                <span className="h-12 w-px bg-gradient-to-b from-transparent via-[rgba(180,220,255,0.3)] to-transparent max-md:hidden" />
              )}
            </div>
          ))}
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section className="flex flex-col gap-8">
        <p className="text-center text-xs font-bold tracking-[0.2em] text-ink-dim">
          동작 방식 · <span className="uppercase">HOW IT WORKS</span>
        </p>
        <h2 className="text-center text-3xl font-extrabold tracking-tight text-white max-md:text-2xl">
          4 단계로 끝나는 자동 QA
        </h2>
        <div className="grid grid-cols-4 gap-5 max-[1100px]:grid-cols-2 max-[600px]:grid-cols-1">
          {steps.map(({ num, title, desc, icon }) => (
            <Card key={num} padding="lg" className="flex flex-col gap-3.5 transition-transform duration-300 hover:-translate-y-1">
              <span className="text-xs font-bold uppercase tracking-[0.18em] text-[rgba(180,220,255,0.55)]">
                {num}
              </span>
              <div
                className="h-12 w-12 text-accent"
                style={{ filter: 'drop-shadow(0 0 14px rgba(140,205,255,0.4))' }}
              >
                {icon}
              </div>
              <h3 className="text-xl font-bold tracking-tight text-white">{title}</h3>
              <p className="text-sm font-medium leading-relaxed text-ink-dim">{desc}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* FEATURES */}
      <section className="flex flex-col gap-8">
        <p className="text-center text-xs font-bold tracking-[0.2em] text-ink-dim">
          주요 기능 · <span className="uppercase">FEATURES</span>
        </p>
        <h2 className="text-center text-3xl font-extrabold tracking-tight text-white max-md:text-2xl">
          AutoQA가 자동으로 처리하는 것들
        </h2>
        <div className="grid grid-cols-4 gap-4 max-[1100px]:grid-cols-2 max-[600px]:grid-cols-1">
          {features.map(({ title, desc, icon }) => (
            <Card
              key={title}
              padding="md"
              className="flex flex-col gap-2.5 transition-transform duration-200 hover:-translate-y-0.5"
            >
              <div
                className="mb-1 h-8 w-8 text-gold-200"
                style={{ filter: 'drop-shadow(0 0 10px rgba(251,191,36,0.4))' }}
              >
                {icon}
              </div>
              <h3 className="text-base font-bold tracking-tight text-white">{title}</h3>
              <p className="text-sm font-medium leading-snug text-ink-dim">{desc}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* FINAL CTA */}
      <Card
        padding="lg"
        className="flex flex-wrap items-center justify-between gap-8"
      >
        <div className="min-w-[280px] flex-1">
          <h2 className="mb-2 text-2xl font-extrabold tracking-tight text-white">
            지금 바로 첫 QA를 실행해보세요
          </h2>
          <p className="text-base font-medium leading-snug text-ink-dim">
            계정을 만들면 즉시 사용할 수 있습니다. 카드 등록 없이 시작하세요.
          </p>
        </div>
        <Button variant="primary" size="lg" onClick={() => go('/signup')}>
          무료로 시작하기 →
        </Button>
      </Card>

      {/* FOOTER */}
      <p className="mt-2 flex justify-center gap-2 text-xs font-medium tracking-wide text-[rgba(180,220,255,0.4)]">
        <span>© 2026 AutoQA</span>
        <span>·</span>
        <span>Autonomous Quality Assurance</span>
      </p>
    </div>
  )
}