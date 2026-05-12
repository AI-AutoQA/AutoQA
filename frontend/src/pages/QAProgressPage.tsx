import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  connectQaSocket,
  REPORT_ID_KEY,
  type QaWsEvent,
  type QaExecuteDoneData,
  type QaExecuteFailedData,
} from '@/api/qaWs'
import { qaApi } from '@/api/qaApi'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

interface ProgressLocationState {
  reportId?: string
  url?: string
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatElapsed(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00:00'
  return `${pad2(Math.floor(seconds / 3600))}:${pad2(Math.floor(seconds / 60) % 60)}:${pad2(
    seconds % 60,
  )}`
}

// /qa/execute 채널은 EXECUTE_STARTED / QA_EXECUTE_DONE / QA_EXECUTE_FAILED 3개만
// 보낸다(API 스펙 §9.1). 스텝 단위 진행 정보는 없으므로 화면은 단순 대기 UI를
// 유지하고, 완료/실패 이벤트가 오면 그에 맞춰 상태를 전환한다.
export default function QAProgressPage() {
  const { jobId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state ?? {}) as ProgressLocationState
  const reportId = jobId ?? locState.reportId ?? null

  type Phase = 'running' | 'done' | 'failed'
  const [phase, setPhase] = useState<Phase>('running')
  const [summary, setSummary] = useState<QaExecuteDoneData | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [targetUrl, setTargetUrl] = useState<string | null>(locState.url ?? null)
  const [startedAtMs, setStartedAtMs] = useState<number>(() => Date.now())
  const [now, setNow] = useState<number>(() => Date.now())

  const completedNotifiedRef = useRef(false)

  // ============ Restore from Redis snapshot (refresh / 재진입 대응) ============
  useEffect(() => {
    if (!reportId) return
    let cancelled = false
    qaApi
      .getPipelineState(reportId)
      .then((data) => {
        if (cancelled) return
        if (typeof data.page_url === 'string' && data.page_url) {
          setTargetUrl((prev) => prev ?? data.page_url)
        }
        const createdMs = Date.parse(data.created_at)
        if (Number.isFinite(createdMs)) {
          setStartedAtMs(createdMs)
        }
        if (data.status === 'COMPLETED') {
          // 새로고침으로 이미 완료된 작업에 들어왔다면 곧장 결과로 이동.
          navigate(`/qa/result/${reportId}`, { replace: true })
        } else if (data.status === 'FAILED' || data.status === 'CANCELLED') {
          setPhase('failed')
          setErrorMessage(data.failure_reason ?? 'QA 실행이 중단되었습니다.')
        }
      })
      .catch(() => {
        // 스냅샷이 없으면 WS 이벤트만으로 진행.
      })
    return () => {
      cancelled = true
    }
  }, [reportId, navigate])

  // ============ Elapsed clock ============
  useEffect(() => {
    if (phase !== 'running') return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [phase])

  // ============ WebSocket subscription ============
  useEffect(() => {
    if (!reportId) return

    const handleExecute = (event: QaWsEvent) => {
      switch (event.eventType) {
        case 'EXECUTE_STARTED':
          // 이미 실행 중 UI 표시 중 — 별도 처리 없음 (스펙 §9.1)
          break
        case 'QA_EXECUTE_DONE': {
          const data = event.data as QaExecuteDoneData | undefined
          if (data) setSummary(data)
          setPhase('done')
          break
        }
        case 'QA_EXECUTE_FAILED': {
          const data = event.data as QaExecuteFailedData | undefined
          setErrorMessage(data?.errorMessage ?? event.message ?? 'QA 실행 실패')
          setPhase('failed')
          break
        }
      }
    }

    const client = connectQaSocket(reportId, {
      onExecute: handleExecute,
      onError: (e) => {
        // eslint-disable-next-line no-console
        console.warn('[QA-WS] error', e)
      },
    })

    return () => {
      client.deactivate()
    }
  }, [reportId])

  // 실행이 끝나면(성공/실패 무관) 활성 reportId 마커를 정리한다.
  // 이후에 /analysis · /qa/scenario · /qa/progress 로 직접 URL 진입하면 가드가
  // /main 으로 보내준다. 결과 페이지(/qa/result/:id)는 마커 없이도 동작한다.
  useEffect(() => {
    if (phase === 'running') return
    if (typeof window === 'undefined') return
    sessionStorage.removeItem(REPORT_ID_KEY)
    if (reportId) {
      sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
      sessionStorage.removeItem(`autoqa.progress.${reportId}`)
      sessionStorage.removeItem(`autoqa.graph.${reportId}`)
    }
  }, [phase, reportId])

  // ============ Desktop notification on done/failed ============
  useEffect(() => {
    if (phase === 'running') return
    if (completedNotifiedRef.current) return
    if (typeof window === 'undefined' || !('Notification' in window)) return
    if (Notification.permission !== 'granted') return
    completedNotifiedRef.current = true
    const title = phase === 'failed' ? 'QA 실행 실패' : 'QA 실행 완료'
    const body =
      phase === 'failed'
        ? errorMessage ?? '실행 중 오류가 발생했습니다.'
        : summary
          ? `성공 ${summary.passed} · 경고 ${summary.partial} · 실패 ${summary.failed} (총 ${summary.totalScenarios})`
          : '결과 페이지에서 확인하세요.'
    try {
      const notification = new Notification(title, {
        body,
        icon: '/AutoQA_logo.png',
        tag: `qa-complete-${reportId}`,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        if (phase === 'done') navigate(`/qa/result/${reportId ?? ''}`)
      }
    } catch {
      // ignore
    }
  }, [phase, summary, errorMessage, reportId, navigate])

  const elapsedSec = useMemo(
    () => Math.max(0, Math.floor((now - startedAtMs) / 1000)),
    [now, startedAtMs],
  )

  const statusLabel =
    phase === 'running' ? 'QA 실행 중' : phase === 'done' ? '실행 완료' : '실행 실패'
  const statusTone =
    phase === 'running' ? 'text-white' : phase === 'done' ? 'text-emerald-300' : 'text-rose-300'

  return (
    <div className="page-container max-w-[1280px] !pt-4 !pb-8">
      <div className="flex flex-col gap-6">
        {/* Top status card */}
        <Card padding="lg">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className={['text-sm font-medium tracking-wide', statusTone].join(' ')}>
                {statusLabel}
              </div>
              <div
                className="mt-1 truncate font-display text-2xl font-bold text-white"
                title={targetUrl ?? undefined}
              >
                {targetUrl ?? '—'}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-[11px] uppercase tracking-[0.18em] text-white/50">
                Elapsed
              </div>
              <div className="font-mono text-2xl font-bold text-white">
                {formatElapsed(elapsedSec)}
              </div>
            </div>
          </div>
        </Card>

        {/* Main body */}
        {phase === 'running' && (
          <Card padding="lg" className="flex flex-col items-center gap-5 py-16 text-center">
            <Spinner />
            <div>
              <div className="font-display text-xl font-bold text-white">
                QA 자동화가 실행 중입니다
              </div>
              <div className="mt-2 text-sm text-white/60">
                시나리오가 모두 실행되는 동안 잠시 기다려주세요.
                <br />
                Playwright 실행은 최대 20분까지 걸릴 수 있습니다.
              </div>
            </div>
            <IndeterminateBar />
          </Card>
        )}

        {phase === 'done' && (
          <Card padding="lg" className="flex flex-col items-center gap-5 py-12 text-center">
            <div className="text-4xl">✓</div>
            <div>
              <div className="font-display text-xl font-bold text-white">QA 실행이 완료되었습니다</div>
              {summary && (
                <div className="mt-3 grid grid-cols-4 gap-3 text-center">
                  <SummaryStat label="전체" value={summary.totalScenarios} />
                  <SummaryStat label="성공" value={summary.passed} tone="ok" />
                  <SummaryStat label="경고" value={summary.partial} tone="warn" />
                  <SummaryStat label="실패" value={summary.failed} tone="err" />
                </div>
              )}
            </div>
            <Button
              type="button"
              variant="primary"
              onClick={() => navigate(`/qa/result/${reportId ?? jobId ?? ''}`)}
            >
              결과 보기 →
            </Button>
          </Card>
        )}

        {phase === 'failed' && (
          <Card padding="lg" className="flex flex-col items-center gap-5 py-12 text-center">
            <div className="text-4xl text-rose-300">✗</div>
            <div>
              <div className="font-display text-xl font-bold text-white">QA 실행에 실패했습니다</div>
              <div
                className="mt-3 max-w-xl break-words rounded-lg bg-rose-500/10 px-4 py-3 text-sm text-rose-200 shadow-[inset_0_0_0_1px_rgba(244,63,94,0.25)]"
              >
                {errorMessage ?? '알 수 없는 오류가 발생했습니다.'}
              </div>
            </div>
            <Button type="button" variant="ghost" onClick={() => navigate('/main')}>
              메인으로
            </Button>
          </Card>
        )}
      </div>
    </div>
  )
}

function Spinner() {
  return (
    <div className="relative h-12 w-12">
      <div className="absolute inset-0 rounded-full border-2 border-white/15" />
      <div className="absolute inset-0 animate-spin rounded-full border-2 border-transparent border-t-white" />
    </div>
  )
}

function IndeterminateBar() {
  return (
    <div className="relative h-1.5 w-72 max-w-full overflow-hidden rounded-full bg-white/10">
      <div
        className="absolute inset-y-0 left-0 w-1/3 animate-pulse rounded-full bg-gradient-to-r from-transparent via-white/80 to-transparent"
        style={{ animation: 'qa-bar-slide 1.6s ease-in-out infinite' }}
      />
      <style>{`
        @keyframes qa-bar-slide {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
      `}</style>
    </div>
  )
}

interface SummaryStatProps {
  label: string
  value: number
  tone?: 'default' | 'ok' | 'warn' | 'err'
}

function SummaryStat({ label, value, tone = 'default' }: SummaryStatProps) {
  const toneClass =
    tone === 'ok'
      ? 'text-emerald-300'
      : tone === 'warn'
        ? 'text-amber-300'
        : tone === 'err'
          ? 'text-rose-300'
          : 'text-white'
  return (
    <div className="rounded-lg bg-white/5 px-3 py-3 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]">
      <div className="text-[11px] uppercase tracking-[0.16em] text-white/50">{label}</div>
      <div className={['mt-1 font-mono text-2xl font-bold', toneClass].join(' ')}>{value}</div>
    </div>
  )
}
