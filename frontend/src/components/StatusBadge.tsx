import type { TestJobStatus } from '@/types'

const CONFIG: Record<TestJobStatus, { label: string; cls: string; pulse?: boolean }> = {
  PENDING: { label: '대기 중',  cls: 'bg-yellow-100 text-yellow-700' },
  RUNNING: { label: '실행 중',  cls: 'bg-blue-100 text-blue-700', pulse: true },
  PASSED:  { label: '통과',     cls: 'bg-green-100 text-green-700' },
  FAILED:  { label: '실패',     cls: 'bg-red-100 text-red-600' },
  ERROR:   { label: '오류',     cls: 'bg-gray-100 text-gray-500' },
}

export default function StatusBadge({ status }: { status: TestJobStatus }) {
  const { label, cls, pulse } = CONFIG[status] ?? CONFIG.ERROR
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ${cls}`}>
      {pulse && <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />}
      {label}
    </span>
  )
}
