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

  // TODO: jobId로 실시간 진행 상태 구독 (WebSocket/polling)
  const currentStep = 1

  return (
    <div className="page-container max-w-2xl">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">QA 진행 중</h1>
          <p className="text-slate-500 mt-1">Job #{jobId}</p>
        </div>
        <Badge variant="running" size="md">실행 중</Badge>
      </div>

      <div className="flex flex-col gap-6">
        <Card>
          <h2 className="font-semibold text-slate-900 mb-6">진행 단계</h2>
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
                        ? 'bg-green-100 text-green-700'
                        : isActive
                          ? 'bg-brand-100 text-brand-700'
                          : 'bg-slate-100 text-slate-400',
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
                          ? 'text-green-700'
                          : isActive
                            ? 'text-slate-900'
                            : 'text-slate-400',
                      ].join(' ')}
                    >
                      {label}
                    </span>
                    {isActive && <LoadingSpinner size="sm" />}
                    {isDone && (
                      <span className="text-xs text-green-600 font-medium">완료</span>
                    )}
                    {isPending && (
                      <span className="text-xs text-slate-300">대기 중</span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </Card>

        <Card padding="none">
          <div className="p-4 border-b border-slate-100">
            <h2 className="font-semibold text-slate-900 text-sm">실시간 로그</h2>
          </div>
          <div className="p-4 bg-slate-900 rounded-b-xl min-h-48 font-mono text-xs text-slate-400">
            {/* TODO: WebSocket 로그 스트리밍 */}
            <p className="text-slate-500">로그를 수신하는 중...</p>
          </div>
        </Card>
      </div>
    </div>
  )
}
