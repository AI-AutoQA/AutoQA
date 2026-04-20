import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { projectApi } from '@/api/projectApi'
import { jobApi } from '@/api/jobApi'
import { useActiveJobStore } from '@/store/activeJobStore'

type TestType = 'smoke' | 'regression' | 'custom'

const TEST_TYPE_LABELS: Record<TestType, string> = {
  smoke:      '스모크',
  regression: '회귀',
  custom:     '커스텀',
}

export default function RunPage() {
  const navigate = useNavigate()
  const setActiveJobId = useActiveJobStore((s) => s.setActiveJobId)

  // 폼 로컬 상태
  const [targetUrl, setTargetUrl]           = useState('')
  const [testType, setTestType]             = useState<TestType>('smoke')
  const [scenarioPrompt, setScenarioPrompt] = useState('')
  const [loading, setLoading]               = useState(false)
  const [error, setError]                   = useState<string | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)

    try {
      let url = targetUrl.trim()
      if (!url.startsWith('http://') && !url.startsWith('https://')) {
        url = 'https://' + url
      }

      // URL 유효성 검사
      const hostname = new URL(url).hostname

      // 프로젝트 생성 → 잡 생성
      const project = await projectApi.create({ name: hostname, baseUrl: url })
      const job = await jobApi.create({
        projectId: project.id,
        testType,
        scenarioPrompt: testType === 'custom' && scenarioPrompt.trim() ? scenarioPrompt.trim() : undefined,
      })

      setActiveJobId(job.id)
      navigate(`/jobs/${job.id}`)
    } catch (err) {
      setError((err as Error).message)
      setLoading(false)
    }
  }

  return (
    <div className="max-w-lg mx-auto pt-6">
      {/* 서비스 헤더 */}
      <div className="text-center mb-8">
        <h1 className="text-3xl font-bold text-gray-900 tracking-tight">AutoQA</h1>
        <p className="text-gray-500 mt-2 text-sm">
          URL을 입력하면 AI가 자동으로 E2E 테스트를 실행합니다.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="bg-white border border-gray-200 rounded-2xl p-6 shadow-sm space-y-5"
      >
        {/* 분석 대상 URL */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">
            분석 대상 URL
          </label>
          <input
            type="text"
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com"
            required
            autoFocus
            className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-transparent
                       placeholder:text-gray-400"
          />
        </div>

        {/* 테스트 유형 선택 */}
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1.5">
            테스트 유형
          </label>
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(TEST_TYPE_LABELS) as TestType[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTestType(t)}
                className={`py-2 text-sm rounded-lg border font-medium transition-colors ${
                  testType === t
                    ? 'border-sky-500 bg-sky-50 text-sky-600'
                    : 'border-gray-200 text-gray-600 hover:border-gray-300 hover:bg-gray-50'
                }`}
              >
                {TEST_TYPE_LABELS[t]}
              </button>
            ))}
          </div>
        </div>

        {/* 시나리오 프롬프트 (커스텀 선택 시만 표시) */}
        {testType === 'custom' && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1.5">
              시나리오 프롬프트
            </label>
            <textarea
              value={scenarioPrompt}
              onChange={(e) => setScenarioPrompt(e.target.value)}
              placeholder="테스트하고 싶은 시나리오를 설명해 주세요. 예: 로그인 후 장바구니에 상품을 추가하고 결제 페이지까지 이동한다."
              rows={3}
              className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-sm
                         focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-transparent
                         resize-none placeholder:text-gray-400"
            />
          </div>
        )}

        {/* 에러 메시지 */}
        {error && (
          <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        {/* 제출 버튼 */}
        <button
          type="submit"
          disabled={loading || !targetUrl.trim()}
          className="w-full py-2.5 bg-sky-600 hover:bg-sky-700
                     disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed
                     text-white text-sm font-semibold rounded-lg transition-colors"
        >
          {loading ? '시작하는 중...' : '분석 시작'}
        </button>
      </form>
    </div>
  )
}
