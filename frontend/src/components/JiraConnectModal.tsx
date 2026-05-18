import { useEffect, useState } from 'react'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import Input from '@/components/common/Input'
import type { JiraConfig } from '@/api/jiraApi'

interface JiraConnectModalProps {
  open: boolean
  onClose: () => void
}

interface FormState {
  base_url: string
  email: string
  api_token: string
  default_project_key: string
  default_issue_type: string
}

const EMPTY_FORM: FormState = {
  base_url: '',
  email: '',
  api_token: '',
  default_project_key: '',
  default_issue_type: '',
}

// ───────────────────────── Mock data ─────────────────────────
// 백엔드 GET /api/v1/jira/config 연동 전까지 UI 확인용 mock.
// 상단 토글로 두 상태(미설정 5필드 / 기설정 3필드)를 둘 다 볼 수 있다.
// 실제 API 붙일 때: 이 블록과 mockHasCreds 토글 UI를 지우고,
// useEffect에서 jiraApi.getConfig() 호출로 교체.
const MOCK_NO_CREDS: JiraConfig = {
  base_url: null,
  email: null,
  api_token: null,
  default_project_key: null,
  default_issue_type: null,
}
const MOCK_WITH_CREDS: JiraConfig = {
  base_url: null,
  email: 'garoo98@naver.com',
  api_token: 'ATATT_mock_token',
  default_project_key: null,
  default_issue_type: null,
}

export default function JiraConnectModal({ open, onClose }: JiraConnectModalProps) {
  const [mockHasCreds, setMockHasCreds] = useState(false)
  const [config, setConfig] = useState<JiraConfig | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)

  useEffect(() => {
    if (!open) return
    const data = mockHasCreds ? MOCK_WITH_CREDS : MOCK_NO_CREDS
    setConfig(data)
    setForm({
      base_url: data.base_url ?? '',
      email: data.email ?? '',
      api_token: data.api_token ?? '',
      default_project_key: data.default_project_key ?? '',
      default_issue_type: data.default_issue_type ?? '',
    })
  }, [open, mockHasCreds])

  const hasCredentials = Boolean(config?.email && config?.api_token)

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    // TODO: 저장 API 연동
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} title="JIRA 티켓 연결">
      {/* mock 전용 토글 — 실제 API 붙이면 제거 */}
      <div className="mb-4 flex items-center gap-2 rounded-lg bg-[rgba(140,205,255,0.08)] p-2 shadow-[inset_0_0_0_1px_rgba(180,220,255,0.2)]">
        <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-ink-mute">
          MOCK
        </span>
        <button
          type="button"
          onClick={() => setMockHasCreds(false)}
          className={`flex-1 rounded-md px-2 py-1 text-xs font-semibold transition-colors ${
            !mockHasCreds
              ? 'bg-[rgba(140,205,255,0.2)] text-white'
              : 'text-ink-mute hover:text-white'
          }`}
        >
          미설정 (5필드)
        </button>
        <button
          type="button"
          onClick={() => setMockHasCreds(true)}
          className={`flex-1 rounded-md px-2 py-1 text-xs font-semibold transition-colors ${
            mockHasCreds
              ? 'bg-[rgba(140,205,255,0.2)] text-white'
              : 'text-ink-mute hover:text-white'
          }`}
        >
          기설정 (3필드)
        </button>
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {!hasCredentials && (
          <>
            <Input
              label="Email"
              type="email"
              placeholder="example@example.com"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              required
              autoComplete="email"
            />
            <Input
              label="API Token"
              type="password"
              placeholder="API 토큰을 입력하세요"
              value={form.api_token}
              onChange={(e) => setForm((p) => ({ ...p, api_token: e.target.value }))}
              required
              autoComplete="off"
            />
          </>
        )}

        <Input
          label="Base URL"
          type="url"
          placeholder="https://example.atlassian.net"
          value={form.base_url}
          onChange={(e) => setForm((p) => ({ ...p, base_url: e.target.value }))}
          required
        />

        <Input
          label="Default Project Key"
          placeholder="예: PROJ"
          value={form.default_project_key}
          onChange={(e) => setForm((p) => ({ ...p, default_project_key: e.target.value }))}
          required
        />

        <Input
          label="Default Issue Type"
          placeholder="예: Bug"
          value={form.default_issue_type}
          onChange={(e) => setForm((p) => ({ ...p, default_issue_type: e.target.value }))}
          required
        />

        <div className="flex gap-2 mt-2">
          <Button type="button" variant="ghost" onClick={onClose} fullWidth>
            취소
          </Button>
          <Button type="submit" fullWidth>
            연결하기
          </Button>
        </div>
      </form>
    </Modal>
  )
}
