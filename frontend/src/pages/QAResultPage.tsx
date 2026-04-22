import { useParams, Link } from 'react-router-dom'
import Card from '@/components/common/Card'
import Badge from '@/components/common/Badge'

export default function QAResultPage() {
  const { jobId } = useParams()

  // TODO: jobId로 결과 데이터 fetch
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
          <h1 className="text-2xl font-bold text-slate-900">QA 결과 레포트</h1>
          <p className="text-slate-500 mt-1">Job #{jobId}</p>
        </div>
        <Badge variant="success" size="md">완료</Badge>
      </div>

      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: '전체', value: result.total, color: 'text-slate-900' },
            { label: '통과', value: result.passed, color: 'text-green-600' },
            { label: '실패', value: result.failed, color: 'text-red-600' },
            { label: '통과율', value: `${passRate}%`, color: passRate >= 80 ? 'text-green-600' : 'text-red-600' },
          ].map(({ label, value, color }) => (
            <Card key={label} className="text-center">
              <p className="text-xs text-slate-500 mb-1">{label}</p>
              <p className={`text-2xl font-bold ${color}`}>{value}</p>
            </Card>
          ))}
        </div>

        <Card>
          <h2 className="font-semibold text-slate-900 mb-4">통과율</h2>
          <div className="flex items-center gap-3">
            <div className="flex-1 h-3 bg-slate-100 rounded-full overflow-hidden">
              <div
                className={[
                  'h-full rounded-full transition-all duration-500',
                  passRate >= 80 ? 'bg-green-500' : passRate >= 50 ? 'bg-amber-500' : 'bg-red-500',
                ].join(' ')}
                style={{ width: `${passRate}%` }}
              />
            </div>
            <span className="text-sm font-semibold text-slate-700 w-12 text-right">
              {passRate}%
            </span>
          </div>
        </Card>

        <Card padding="none">
          <div className="p-6 border-b border-slate-100">
            <h2 className="font-semibold text-slate-900">테스트 케이스</h2>
          </div>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <p className="text-slate-400 text-sm">테스트 결과가 없습니다.</p>
          </div>
        </Card>

        <div className="flex justify-between">
          <Link
            to="/analysis"
            className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium border border-brand-600 text-brand-600 hover:bg-brand-50 transition-colors duration-150"
          >
            목록으로
          </Link>
          <Link
            to="/qa/scenario"
            className="inline-flex items-center px-4 py-2 rounded-lg text-sm font-medium bg-brand-600 text-white hover:bg-brand-700 transition-colors duration-150"
          >
            새 QA 시작
          </Link>
        </div>
      </div>
    </div>
  )
}
