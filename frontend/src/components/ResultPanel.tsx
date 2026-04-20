import type { TestResult } from '@/types'

interface Props {
  result: TestResult
  reportPath: string | null
}

export default function ResultPanel({ result, reportPath }: Props) {
  const passRate =
    result.totalTests > 0
      ? Math.round((result.passedTests / result.totalTests) * 100)
      : 0

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-sm">
      <h3 className="text-sm font-semibold text-gray-700 mb-4">테스트 결과</h3>

      {/* 수치 요약 */}
      <div className="grid grid-cols-4 gap-4 mb-4 text-center">
        <div>
          <p className="text-2xl font-bold text-gray-900">{result.totalTests}</p>
          <p className="text-xs text-gray-500 mt-0.5">전체</p>
        </div>
        <div>
          <p className="text-2xl font-bold text-green-600">{result.passedTests}</p>
          <p className="text-xs text-gray-500 mt-0.5">통과</p>
        </div>
        <div>
          <p className="text-2xl font-bold text-red-500">{result.failedTests}</p>
          <p className="text-xs text-gray-500 mt-0.5">실패</p>
        </div>
        <div>
          <p className="text-2xl font-bold text-gray-900">{passRate}%</p>
          <p className="text-xs text-gray-500 mt-0.5">통과율</p>
        </div>
      </div>

      {/* 통과율 바 */}
      <div className="w-full bg-gray-100 rounded-full h-2 mb-4">
        <div
          className={`h-2 rounded-full transition-all ${passRate >= 80 ? 'bg-green-500' : passRate >= 50 ? 'bg-yellow-400' : 'bg-red-500'}`}
          style={{ width: `${passRate}%` }}
        />
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">
          소요 시간: {(result.durationMs / 1000).toFixed(1)}s
        </p>
        {reportPath && (
          <a
            href={reportPath}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm text-sky-600 hover:underline font-medium"
          >
            리포트 보기 →
          </a>
        )}
      </div>
    </div>
  )
}
