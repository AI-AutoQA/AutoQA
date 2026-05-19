import { useEffect, useState } from 'react'
import axios from 'axios'
import Modal from '@/components/common/Modal'
import Button from '@/components/common/Button'
import { jiraApi, type JiraReissueResult } from '@/api/jiraApi'

interface Props {
  open: boolean
  scenarioId: number
  previousKey: string
  onClose: () => void
  onReissued: (data: { scenarioId: number; result: JiraReissueResult }) => void
}

type Phase = 'confirm' | 'submitting' | 'done' | 'error'

// 백엔드 message 추출 (JiraConnectModal 의 extractMessage 와 동일 패턴 — interceptor
// 가 plain Error 로 변환해서 reject 하므로 보통 Error 인스턴스).
function extractMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const data = err.response?.data as { message?: string } | undefined
    return data?.message ?? err.message ?? fallback
  }
  if (err instanceof Error) return err.message || fallback
  if (typeof err === 'string') return err
  return fallback
}

export default function JiraReissueModal({
  open,
  scenarioId,
  previousKey,
  onClose,
  onReissued,
}: Props) {
  const [phase, setPhase] = useState<Phase>('confirm')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [result, setResult] = useState<JiraReissueResult | null>(null)

  useEffect(() => {
    if (!open) return
    setPhase('confirm')
    setErrorMsg(null)
    setResult(null)
  }, [open])

  const handleConfirm = async () => {
    setPhase('submitting')
    try {
      const data = await jiraApi.reissueScenario(scenarioId)
      setResult(data)
      setPhase('done')
      onReissued({ scenarioId, result: data })
    } catch (err) {
      setErrorMsg(extractMessage(err, '재발급 실패'))
      setPhase('error')
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="JIRA 이슈 재발급">
      {phase === 'confirm' && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-ink-soft leading-relaxed">
            이전 이슈{' '}
            <span className="font-mono font-bold text-accent">{previousKey}</span>{' '}
            은 Jira 에 그대로 남습니다. 필요하면 Jira UI 에서 직접 close 해주세요.
          </p>
          <p className="text-xs text-ink-mute">
            새 이슈를 생성하시겠습니까? (재발급은 시나리오당 최대 3회)
          </p>
          <div className="mt-2 flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose} fullWidth>
              취소
            </Button>
            <Button type="button" onClick={handleConfirm} fullWidth>
              재발급
            </Button>
          </div>
        </div>
      )}

      {phase === 'submitting' && (
        <div className="flex items-center justify-center gap-3 py-8">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
          <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
            재발급 중...
          </span>
        </div>
      )}

      {phase === 'done' && result && (
        <div className="flex flex-col items-center gap-4 py-2 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[rgba(168,255,217,0.12)] shadow-[inset_0_0_0_1px_rgba(168,255,217,0.3)]">
            <svg
              className="h-6 w-6 text-status-ok"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <p className="text-sm text-ink-soft">재발급 완료 ({result.reissueCount}/3)</p>
          <a
            href={result.url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-base font-bold text-accent hover:underline"
          >
            {result.key} ↗
          </a>
          <p className="text-xs text-ink-mute">
            이전 이슈 {result.previousKey} 은 Jira 에 그대로 남아있습니다.
          </p>
          <Button type="button" onClick={onClose} fullWidth>
            닫기
          </Button>
        </div>
      )}

      {phase === 'error' && (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <p className="text-sm font-semibold text-status-err">재발급할 수 없습니다</p>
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
