import { useEffect, useState } from 'react'
import axios from 'axios'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import { jiraApi, type JiraReportResetResult } from '@/api/jiraApi'

interface Props {
  open: boolean
  reportId: string
  // 현재 발급된 시나리오 키 목록 — 확인 모달에서 사용자가 영향 범위를 미리 인지하게.
  issuedKeys: string[]
  onClose: () => void
  onResetDone: (result: JiraReportResetResult) => void
}

type Phase = 'confirm' | 'submitting' | 'done' | 'error'

function extractMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string } | undefined
    return data?.message ?? err.message ?? fallback
  }
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'string') return err
  return fallback
}

export default function JiraResetModal({
  open,
  reportId,
  issuedKeys,
  onClose,
  onResetDone,
}: Props) {
  const [phase, setPhase] = useState<Phase>('confirm')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [result, setResult] = useState<JiraReportResetResult | null>(null)

  useEffect(() => {
    if (!open) return
    setPhase('confirm')
    setErrorMsg(null)
    setResult(null)
  }, [open])

  const handleConfirm = async () => {
    setPhase('submitting')
    try {
      const data = await jiraApi.resetReportIssues(reportId)
      setResult(data)
      setPhase('done')
      onResetDone(data)
    } catch (err) {
      setErrorMsg(extractMessage(err, '초기화 실패'))
      setPhase('error')
    }
  }

  // 확인 단계와 완료 단계 모두에서 이전/이번에 영향받은 키 목록을 보여준다.
  const keysToShow = result?.previousKeys ?? issuedKeys

  return (
    <Modal open={open} onClose={onClose} title="JIRA 발급 초기화">
      {phase === 'confirm' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-ink-soft leading-relaxed">
            이 보고서의 모든 JIRA 발급 정보를 초기화합니다. 이후 새 워크스페이스 / project
            로 다시 발급할 수 있습니다.
          </p>
          <p className="text-sm text-status-err leading-relaxed">
            <strong>주의:</strong> Jira 에 만들어진 이슈 {issuedKeys.length}개는 그대로
            남으니 Jira UI 에서 직접 close 해주세요.
          </p>
          {issuedKeys.length > 0 && (
            <div className="rounded-lg bg-white/[0.03] px-3 py-2 max-h-32 overflow-y-auto">
              <div className="flex flex-wrap gap-1.5">
                {issuedKeys.map((k) => (
                  <span
                    key={k}
                    className="font-mono text-[11px] font-semibold text-accent rounded px-1.5 py-0.5 bg-[rgba(140,205,255,0.1)]"
                  >
                    {k}
                  </span>
                ))}
              </div>
            </div>
          )}
          <p className="text-xs text-ink-mute">초기화는 보고서당 최대 2회까지 가능.</p>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose} fullWidth>
              취소
            </Button>
            <Button type="button" variant="danger" onClick={handleConfirm} fullWidth>
              초기화
            </Button>
          </div>
        </div>
      )}

      {phase === 'submitting' && (
        <div className="flex items-center justify-center gap-3 py-8">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
          <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
            초기화 중...
          </span>
        </div>
      )}

      {phase === 'done' && result && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[rgba(168,255,217,0.12)] shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3)]">
              <svg
                className="h-5 w-5 text-status-ok"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <div>
              <div className="text-sm font-semibold text-white">
                초기화 완료 · {result.clearedScenarioCount}건 클리어
              </div>
              <div className="text-xs text-ink-mute">
                초기화 횟수 {result.resetCount}/2
              </div>
            </div>
          </div>
          {keysToShow.length > 0 && (
            <div>
              <p className="text-xs text-ink-mute mb-2">
                아래 이슈는 Jira 측에 그대로 남아있으니 직접 close 해주세요:
              </p>
              <div className="rounded-lg bg-white/[0.03] px-3 py-2 max-h-40 overflow-y-auto">
                <div className="flex flex-wrap gap-1.5">
                  {keysToShow.map((k) => (
                    <span
                      key={k}
                      className="font-mono text-[11px] font-semibold text-accent rounded px-1.5 py-0.5 bg-[rgba(140,205,255,0.1)]"
                    >
                      {k}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
          <Button type="button" onClick={onClose} fullWidth>
            닫기
          </Button>
        </div>
      )}

      {phase === 'error' && (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <p className="text-sm font-semibold text-status-err">초기화할 수 없습니다</p>
          <p className="text-xs text-ink-mute break-words">
            {errorMsg ?? '알 수 없는 오류'}
          </p>
          <Button type="button" variant="ghost" onClick={onClose} fullWidth>
            닫기
          </Button>
        </div>
      )}
    </Modal>
  )
}
