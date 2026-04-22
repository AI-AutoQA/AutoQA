import Card from '@/components/common/Card'
import Badge from '@/components/common/Badge'

export default function AnalysisPage() {
  return (
    <div className="page-container">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-slate-900">분석</h1>
        <p className="text-slate-500 mt-1">QA 분석 결과를 확인합니다.</p>
      </div>

      <Card padding="none">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">분석 목록</h2>
          <Badge variant="default">총 0건</Badge>
        </div>

        <div className="flex flex-col items-center justify-center py-16 text-center">
          <svg
            className="w-14 h-14 text-slate-300 mb-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
            />
          </svg>
          <p className="text-slate-400 text-sm">분석 결과가 없습니다.</p>
          <p className="text-slate-300 text-xs mt-1">QA를 실행하면 결과가 여기에 표시됩니다.</p>
        </div>
      </Card>
    </div>
  )
}
