import { useParams } from 'react-router-dom'
import Card from '@/components/common/Card'
import Badge from '@/components/common/Badge'
import LoadingSpinner from '@/components/common/LoadingSpinner'

const steps = [
  { key: 'analyze', label: '시나리오 분석' },
  { key: 'generate', label: '테스트 케이스 생성' },
  { key: 'run', label: '테스트 실행' },
  { key: 'report', label: '결과 정리' },
]

export default function QAProgressPage() {
  const { jobId } = useParams()

  const currentStep = 1

  return (
    <div className="page-container max-w-2xl">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">QA 진행 중</h1>
          <p className="text-ink-mute mt-1">Job #{jobId}</p>
        </div>
        <Badge variant="running" size="md">실행 중</Badge>
      </div>

      <div className="flex flex-col gap-6">
        <Card>
          <h2 className="font-semibold text-white mb-6">진행 단계</h2>
          <div className="flex flex-col gap-4">
            {steps.map(({ key, label }, idx) => {
              const isDone = idx < currentStep
              const isActive = idx === currentStep
              const isPending = idx > currentStep

              return (
                <div key={key} className="flex items-center gap-4">
                  <div
                    className={[
                      'w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-sm font-medium',
                      isDone
                        ? 'bg-emerald-700 text-white shadow-badge-ok'
                        : isActive
                          ? 'bg-[rgba(140,205,255,0.15)] text-accent shadow-[inset_0_0_0_1px_rgba(180,220,255,0.5),0_0_18px_rgba(140,205,255,0.25)]'
                          : 'bg-white/[0.06] text-ink-mute shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]',
                    ].join(' ')}
                  >
                    {isDone ? (
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    ) : (
                      idx + 1
                    )}
                  </div>
                  <div className="flex-1 flex items-center justify-between">
                    <span
                      className={[
                        'text-sm font-medium',
                        isDone
                          ? 'text-status-ok'
                          : isActive
                            ? 'text-white'
                            : 'text-ink-mute',
                      ].join(' ')}
                    >
                      {label}
                    </span>
                    {isActive && <LoadingSpinner size="sm" />}
                    {isDone && (
                      <span className="text-xs text-status-ok font-medium">완료</span>
                    )}
                    {isPending && (
                      <span className="text-xs text-ink-mute">대기 중</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </Card>

        <Card padding="none">
          <div className="p-4 border-b border-white/10">
            <h2 className="font-semibold text-white text-sm">실시간 로그</h2>
          </div>
          <div className="p-4 bg-black/40 rounded-b-2xl min-h-48 font-mono text-xs text-ink-dim">
            <p className="text-ink-mute">로그를 수신하는 중...</p>
          </div>
        </Card>
      </div>
    </div>
  )
}
