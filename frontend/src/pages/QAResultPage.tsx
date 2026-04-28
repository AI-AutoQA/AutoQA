import { useParams, Link } from 'react-router-dom'
import Card from '@/components/common/Card'
import Badge from '@/components/common/Badge'

export default function QAResultPage() {
  const { jobId } = useParams()

  const result = {
    total: 0,
    passed: 0,
    failed: 0,
    durationMs: 0,
    passRate: 0,
  }

  const passRate = result.total > 0 ? Math.round((result.passed / result.total) * 100) : 0

  return (
    <div className="page-container max-w-3xl">
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">QA 결과 레포트</h1>
          <p className="text-ink-mute mt-1">Job #{jobId}</p>
        </div>
        <Badge variant="success" size="md">완료</Badge>
      </div>

      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: '전체', value: result.total, color: 'text-white' },
            { label: '통과', value: result.passed, color: 'text-status-ok' },
            { label: '실패', value: result.failed, color: 'text-status-err' },
            {
              label: '통과율',
              value: `${passRate}%`,
              color: passRate >= 80 ? 'text-status-ok' : 'text-status-err',
            },
          ].map(({ label, value, color }) => (
            <Card key={label} className="text-center">
              <p className="text-xs text-ink-mute mb-1 uppercase tracking-wider">{label}</p>
              <p className={`text-2xl font-bold ${color}`}>{value}</p>
            </Card>
          ))}
        </div>

        <Card>
          <h2 className="font-semibold text-white mb-4">통과율</h2>
          <div className="flex items-center gap-3">
            <div className="flex-1 h-3 bg-white/[0.06] rounded-full overflow-hidden shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]">
              <div
                className={[
                  'h-full rounded-full transition-all duration-500',
                  passRate >= 80
                    ? 'bg-emerald-500 shadow-[0_0_18px_rgba(34,197,94,0.6)]'
                    : passRate >= 50
                      ? 'bg-amber-500 shadow-[0_0_18px_rgba(245,158,11,0.6)]'
                      : 'bg-rose-500 shadow-[0_0_18px_rgba(244,63,94,0.6)]',
                ].join(' ')}
                style={{ width: `${passRate}%` }}
              />
            </div>
            <span className="text-sm font-semibold text-ink-soft w-12 text-right">
              {passRate}%
            </span>
          </div>
        </Card>

        <Card padding="none">
          <div className="p-6 border-b border-white/10">
            <h2 className="font-semibold text-white">테스트 케이스</h2>
          </div>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-ink-mute text-sm">테스트 결과가 없습니다.</p>
          </div>
        </Card>

        <div className="flex justify-between">
          <Link
            to="/analysis"
            className="inline-flex items-center px-4 py-2 rounded-xl text-sm font-bold text-white bg-transparent hover:bg-[rgba(140,205,255,0.08)] shadow-btn hover:shadow-btn-hover transition-all duration-200"
          >
            목록으로
          </Link>
          <Link
            to="/qa/scenario"
            className="inline-flex items-center px-4 py-2 rounded-xl text-sm font-bold text-white bg-[rgba(140,205,255,0.12)] hover:bg-[rgba(140,205,255,0.2)] shadow-btn-primary hover:shadow-btn-primary-hover transition-all duration-200"
          >
            새 QA 시작
          </Link>
        </div>
      </div>
    </div>
  )
}
