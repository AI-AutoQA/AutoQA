import type { TestJobStatus } from '@/types'

interface Step {
  key: string
  label: string
}

const STEPS: Step[] = [
  { key: 'PENDING', label: '대기 중' },
  { key: 'RUNNING', label: '실행 중' },
  { key: 'DONE',    label: '완료' },
]

function stepIndex(status: TestJobStatus): number {
  if (status === 'PENDING') return 0
  if (status === 'RUNNING') return 1
  return 2
}

export default function PhaseIndicator({ status }: { status: TestJobStatus }) {
  const current = stepIndex(status)
  const isFailed = status === 'FAILED' || status === 'ERROR'

  return (
    <div className="flex items-center">
      {STEPS.map((step, i) => {
        const done    = i < current
        const active  = i === current
        const failed  = isFailed && i === 2

        const circleClass = failed
          ? 'bg-red-500 text-white'
          : done
          ? 'bg-green-500 text-white'
          : active
          ? 'bg-sky-500 text-white ring-4 ring-sky-100'
          : 'bg-gray-200 text-gray-400'

        const labelClass = failed
          ? 'text-red-500 font-medium'
          : active
          ? 'text-sky-600 font-medium'
          : done
          ? 'text-green-600'
          : 'text-gray-400'

        return (
          <div key={step.key} className="flex items-center">
            <div className="flex flex-col items-center">
              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-all ${circleClass}`}>
                {done ? '✓' : failed ? '✕' : i + 1}
              </div>
              <span className={`text-xs mt-1 whitespace-nowrap ${labelClass}`}>
                {failed && i === 2 ? (status === 'ERROR' ? '오류' : '실패') : step.label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={`w-16 h-0.5 mb-5 mx-2 transition-colors ${i < current ? 'bg-green-400' : 'bg-gray-200'}`} />
            )}
          </div>
        )
      })}
    </div>
  )
}
