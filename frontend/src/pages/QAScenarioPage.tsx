import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import Textarea from '@/components/common/Textarea'

const testTypes = [
  {
    value: 'smoke',
    label: '스모크 테스트',
    description: '핵심 기능이 정상 동작하는지 빠르게 확인합니다.',
  },
  {
    value: 'regression',
    label: '회귀 테스트',
    description: '변경 사항이 기존 기능에 영향을 미치지 않는지 확인합니다.',
  },
  {
    value: 'custom',
    label: '커스텀 테스트',
    description: '직접 시나리오를 작성해 원하는 테스트를 실행합니다.',
  },
]

export default function QAScenarioPage() {
  const navigate = useNavigate()
  const [form, setForm] = useState({
    url: '',
    testType: 'smoke',
    scenario: '',
  })
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    try {
      // TODO: QA 시작 API 연동 후 jobId 받아서 이동
      // const job = await jobApi.create(...)
      navigate('/qa/progress/1')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="page-container max-w-2xl">
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-white">QA 시나리오</h1>
        <p className="text-ink-mute mt-1">테스트할 대상과 시나리오를 설정합니다.</p>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-6">
        <Card>
          <h2 className="font-semibold text-white mb-4">대상 URL</h2>
          <Input
            label="URL"
            type="url"
            placeholder="https://example.com"
            value={form.url}
            onChange={(e) => setForm({ ...form, url: e.target.value })}
            hint="테스트를 실행할 서비스 URL을 입력해주세요."
            required
          />
        </Card>

        <Card>
          <h2 className="font-semibold text-white mb-4">테스트 유형</h2>
          <div className="flex flex-col gap-3">
            {testTypes.map(({ value, label, description }) => (
              <label
                key={value}
                className={[
                  'flex items-start gap-3 p-4 rounded-xl cursor-pointer transition-all duration-200',
                  form.testType === value
                    ? 'bg-[rgba(140,205,255,0.1)] shadow-[inset_0_0_0_1px_rgba(180,220,255,0.5),0_0_24px_rgba(140,205,255,0.18)]'
                    : 'bg-transparent hover:bg-white/[0.04] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.22)]',
                ].join(' ')}
              >
                <input
                  type="radio"
                  name="testType"
                  value={value}
                  checked={form.testType === value}
                  onChange={(e) => setForm({ ...form, testType: e.target.value })}
                  className="mt-0.5 accent-[#c8e7ff]"
                />
                <div>
                  <p className="font-medium text-white text-sm">{label}</p>
                  <p className="text-ink-mute text-xs mt-0.5">{description}</p>
                </div>
              </label>
            ))}
          </div>
        </Card>

        {form.testType === 'custom' && (
          <Card>
            <h2 className="font-semibold text-white mb-4">시나리오 작성</h2>
            <Textarea
              label="테스트 시나리오"
              placeholder={'예시:\n1. 로그인 페이지에 접속한다.\n2. 이메일과 비밀번호를 입력한다.\n3. 로그인 버튼을 클릭한다.\n4. 메인 페이지로 이동되는지 확인한다.'}
              value={form.scenario}
              onChange={(e) => setForm({ ...form, scenario: e.target.value })}
              rows={8}
              hint="자연어로 테스트 시나리오를 작성해주세요."
            />
          </Card>
        )}

        <div className="flex justify-end gap-3">
          <Button type="button" variant="ghost" onClick={() => navigate(-1)}>
            취소
          </Button>
          <Button type="submit" loading={loading}>
            QA 시작
          </Button>
        </div>
      </form>
    </div>
  )
}
