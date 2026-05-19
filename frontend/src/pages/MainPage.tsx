import { useEffect, useMemo, useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import Card from '@/components/common/Card'
import Button from '@/components/common/Button'
import { qaApi, type QaReport } from '@/api/qaApi'
import {
  REPORT_ID_KEY,
  connectQaSocket,
  type QaWsEvent,
  type PipelineDetailStageData,
  type PlaywrightRealtimeEvent,
  type QaExecuteDoneData,
  type QaExecuteFailedData,
} from '@/api/qaWs'

interface HistoryEntry {
  id: string
  date: string
  isoMonth: string
  url: string
  duration: string
  issues: number
  total: number
  createdAtMs: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatCreatedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function isoMonth(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--'
  const totalSeconds = Math.round(seconds)
  const h = Math.floor(totalSeconds / 3600)
  const m = Math.floor((totalSeconds % 3600) / 60)
  const s = totalSeconds % 60
  if (h > 0) return `${h}시간 ${m}분`
  if (m > 0) return `${m}분 ${s}초`
  return `${s}초`
}

function reportToEntry(r: QaReport): HistoryEntry {
  const ts = new Date(r.created_at).getTime()
  // 백엔드의 r.duration 은 ms 단위. formatDuration 은 초를 받으므로 /1000.
  return {
    id: r.report_id,
    date: formatCreatedAt(r.created_at),
    isoMonth: isoMonth(r.created_at),
    url: r.page_url,
    duration: formatDuration(r.duration / 1000),
    issues: r.fail_count,
    total: r.total_scenarios,
    createdAtMs: Number.isFinite(ts) ? ts : Date.now(),
  }
}

function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00'
  const s = Math.floor(ms / 1000)
  const m = Math.floor(s / 60)
  const sec = s % 60
  return `${pad2(m)}:${pad2(sec)}`
}

const URL_PATTERN = /^https?:\/\/.+/i
const MONTH_NAMES = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월']

// ============ 전체 QA 파이프라인 진행률 매핑 ============
// 백엔드 detail_order 는 분석/AI 단계에만 갱신되고 READY_TO_EXECUTE 이후로는
// 신호가 없다. 메인 페이지 진행 카드는 분석 → 시나리오 생성 → 검토 대기 →
// 실행 → 완료 까지 전 과정을 보여줘야 하므로, 프론트에서 status + detail_stage
// 를 percent + message 로 매핑해 단계 사이의 공백을 채운다.
//
// 구간:
//   0..30   분석 (PAGE_ANALYZING)
//   30..55  AI 시나리오 생성 (SCENARIO_GENERATING)
//   60      시나리오 검토 대기 (READY_TO_EXECUTE)
//   65..95  QA 실행 (EXECUTING) — playwright progress.percent 로 세분화
//   100     완료 / 실패 / 취소
interface PhaseSpec {
  percent: number
  message: string
}

const DETAIL_STAGE_PHASE: Record<string, PhaseSpec> = {
  PAGE_ANALYSIS_REQUESTED: { percent: 3, message: '페이지 분석 요청됨' },
  ANALYSIS_SERVER_STARTING: { percent: 8, message: '분석 서버 준비 중' },
  SITE_ANALYZING: { percent: 18, message: '사이트 분석 중' },
  ANALYSIS_RESULT_CHECKING: { percent: 28, message: '분석 결과 점검 중' },
  AI_SERVER_REQUESTED: { percent: 32, message: 'AI 서버 요청됨' },
  AI_SERVER_STARTING: { percent: 38, message: 'AI 서버 시작 중' },
  AI_SERVER_LOADING: { percent: 44, message: 'AI 모델 로드 중' },
  SCENARIO_GENERATING: { percent: 50, message: '시나리오 생성 중' },
  VALIDATING_AND_PREPARING: { percent: 55, message: '검증 및 준비 중' },
  EXECUTE_REQUESTED: { percent: 62, message: 'QA 실행 요청됨' },
  EXECUTE_SERVER_STARTING: { percent: 65, message: '실행 서버 시작 중' },
  EXECUTING: { percent: 70, message: 'QA 실행 중' },
}

const STATUS_PHASE: Record<string, PhaseSpec> = {
  PAGE_ANALYZING: { percent: 5, message: '페이지 분석 중' },
  SCENARIO_GENERATING: { percent: 45, message: '시나리오 생성 중' },
  READY_TO_EXECUTE: { percent: 60, message: '시나리오 확인' },
  EXECUTING: { percent: 70, message: 'QA 실행 중' },
  COMPLETED: { percent: 100, message: '실행 완료' },
  FAILED: { percent: 100, message: '실패' },
  CANCELLED: { percent: 100, message: '취소됨' },
}

function resolvePhase(
  status: string | null | undefined,
  detailStage: string | null | undefined,
): PhaseSpec | null {
  // 같은 reportId 안에서 detail_stage 가 status 보다 세분화돼 있으므로 우선 채택.
  // detail_stage 가 모르는 키면 status 로 폴백.
  if (detailStage && DETAIL_STAGE_PHASE[detailStage]) {
    return DETAIL_STAGE_PHASE[detailStage]
  }
  if (status && STATUS_PHASE[status]) {
    return STATUS_PHASE[status]
  }
  return null
}

// 실행 중 playwright 의 진행률(0..100)을 전체 진행률 70..95 구간으로 매핑.
function executeProgressToOverall(pwPercent: number): number {
  const clamped = Math.max(0, Math.min(100, pwPercent))
  return Math.round(70 + (clamped / 100) * 25)
}

export default function MainPage() {
  const navigate = useNavigate()
  const [url, setUrl] = useState('')
  const [search, setSearch] = useState('')
  const [monthFilter, setMonthFilter] = useState<string>('') // 'YYYY-MM' or ''
  const [pickerYear, setPickerYear] = useState(() => new Date().getFullYear())
  const [pickerOpen, setPickerOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [entries, setEntries] = useState<HistoryEntry[]>([])
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [authModalOpen, setAuthModalOpen] = useState(false)
  const [authId, setAuthId] = useState('')
  const [authPw, setAuthPw] = useState('')
  const [authMsg, setAuthMsg] = useState<string | null>(null)
  const [authPrompt, setAuthPrompt] = useState('')
  const [activeReportId, setActiveReportId] = useState<string | null>(() =>
    typeof window !== 'undefined' ? sessionStorage.getItem(REPORT_ID_KEY) : null,
  )
  const [stageMessage, setStageMessage] = useState<string>('분석 시작 중')
  const [stagePercent, setStagePercent] = useState<number>(0)
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null)
  const [fallbackStartMs, setFallbackStartMs] = useState<number | null>(null)
  const [analysisDone, setAnalysisDone] = useState(false)
  const [executeDone, setExecuteDone] = useState(false)
  const [executeSummary, setExecuteSummary] = useState<QaExecuteDoneData | null>(null)
  const [executeError, setExecuteError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const datePickerRef = useRef<HTMLDivElement | null>(null)
  const analysisDoneNotifiedRef = useRef(false)
  const executeDoneNotifiedRef = useRef(false)
  // 전체 진행률은 단조 증가만 — 백엔드 detail_order 가 stale 한 값으로 잠시
  // 돌아오거나 status/detail_stage 가 동시에 도착하면서 뒤로 점프하는 걸 막는다.
  const maxStagePercentRef = useRef(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    qaApi
      .getReports()
      .then((reports) => {
        console.log('[MainPage] getReports result =', reports)
        if (cancelled) return
        const mapped = reports.map(reportToEntry)
        console.log('[MainPage] mapped entries =', mapped)
        setEntries(mapped)
      })
      .catch((e: unknown) => {
        console.error('[MainPage] getReports failed', e)
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'QA 기록을 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Tick every second to refresh "elapsed" display while a QA is running
  const activeEntry = useMemo(() => {
    if (!activeReportId) return null
    return entries.find((e) => e.id === activeReportId) ?? null
  }, [entries, activeReportId])
  const isRunning = !!activeReportId && (!activeEntry || activeEntry.total === 0)

  useEffect(() => {
    if (!isRunning) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [isRunning])

  // Reset notification dedup state when a new analysis starts
  useEffect(() => {
    setAnalysisDone(false)
    analysisDoneNotifiedRef.current = false
    setExecuteDone(false)
    setExecuteSummary(null)
    setExecuteError(null)
    executeDoneNotifiedRef.current = false
    // 새 reportId 진입 시 단조 진행률 추적도 0 으로 초기화.
    maxStagePercentRef.current = 0
  }, [activeReportId])

  // Fire desktop notification whenever analysisDone transitions to true
  useEffect(() => {
    if (!analysisDone) return
    if (analysisDoneNotifiedRef.current) return
    if (typeof window === 'undefined' || !('Notification' in window)) return
    if (Notification.permission !== 'granted') return
    analysisDoneNotifiedRef.current = true
    try {
      const notification = new Notification('QA 분석 완료', {
        body: '시나리오 검토 후 다음 단계를 진행하세요.',
        icon: '/AutoQA_logo.png',
        tag: `qa-ready-${activeReportId}`,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        navigate('/analysis', { state: { reportId: activeReportId } })
      }
    } catch {
      // ignore
    }
  }, [analysisDone, activeReportId, navigate])

  // Fire desktop notification when QA execution finishes (success or failure)
  useEffect(() => {
    if (!executeDone) return
    if (executeDoneNotifiedRef.current) return
    if (typeof window === 'undefined' || !('Notification' in window)) return
    if (Notification.permission !== 'granted') return
    executeDoneNotifiedRef.current = true
    const title = executeError ? 'QA 실행 실패' : 'QA 실행 완료'
    const body = executeError
      ? executeError
      : executeSummary
        ? `성공 ${executeSummary.passed} · 경고 ${executeSummary.partial} · 실패 ${executeSummary.failed} (총 ${executeSummary.totalScenarios})`
        : '결과 페이지에서 확인하세요.'
    try {
      const notification = new Notification(title, {
        body,
        icon: '/AutoQA_logo.png',
        tag: `qa-complete-${activeReportId}`,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        navigate(`/qa/result/${activeReportId}`)
      }
    } catch {
      // ignore
    }
  }, [executeDone, executeError, executeSummary, activeReportId, navigate])

  // Subscribe to QA pipeline events to display current stage + progress
  useEffect(() => {
    if (!isRunning || !activeReportId) return
    const cacheKey = `autoqa.progress.${activeReportId}`
    let bestMessage = '분석 시작 중'
    let bestPercent = 0
    let bestUrl: string | null = null
    let bestStartMs: number | null = null
    // MainPage 자신의 progress cache 만 신뢰 — autoqa.analysis cache 는
    // AnalysisPage 가 SCENARIO_GENERATE_DONE 시 percent=100, eta='완료' 로
    // 셋업해두기 때문에 MainPage 의 전체 진행률과 충돌. fallback 으로 쓰면
    // 시나리오 생성 이후 단계에서 100% 가 되어버리는 버그가 생긴다.
    try {
      const raw = sessionStorage.getItem(cacheKey)
      if (raw) {
        const data = JSON.parse(raw) as {
          stageMessage?: string
          stagePercent?: number
          url?: string
          startedAtMs?: number
        }
        if (typeof data.stageMessage === 'string' && data.stageMessage) {
          bestMessage = data.stageMessage
        }
        if (typeof data.stagePercent === 'number') {
          bestPercent = Math.max(0, Math.min(100, data.stagePercent))
        }
        if (typeof data.url === 'string' && data.url) bestUrl = data.url
        if (typeof data.startedAtMs === 'number') bestStartMs = data.startedAtMs
      }
    } catch {
      // ignore corrupt cache
    }
    setStageMessage(bestMessage)
    setStagePercent(bestPercent)
    maxStagePercentRef.current = Math.max(maxStagePercentRef.current, bestPercent)
    setFallbackUrl(bestUrl)
    setFallbackStartMs(bestStartMs)

    // 전체 진행률을 단조 증가로만 갱신. 동일/낮은 값은 무시.
    const bumpPercent = (next: number) => {
      const clamped = Math.max(0, Math.min(100, next))
      if (clamped <= maxStagePercentRef.current) return
      maxStagePercentRef.current = clamped
      setStagePercent(clamped)
    }
    // stageMessage 도 max 진행률과 함께 라쳇한다. retry 로 백엔드 status 가
    // 이전 단계(SCENARIO_GENERATING) 로 되돌아오는 경우, percent 는 bumpPercent
    // 가 막아도 message 만 따로 후퇴해서 진행 바와 라벨이 어긋나는 문제 방지.
    // (예: percent=55% 인데 라벨은 "시나리오 생성 중")
    const advanceStage = (next: number, message: string) => {
      const clamped = Math.max(0, Math.min(100, next))
      if (clamped < maxStagePercentRef.current) return
      if (clamped > maxStagePercentRef.current) {
        maxStagePercentRef.current = clamped
        setStagePercent(clamped)
      }
      setStageMessage(message)
    }
    // 종결 상태(완료/실패/취소)에서 percent 를 강제 설정. 단조 가드 우회.
    const forcePercent = (next: number) => {
      const clamped = Math.max(0, Math.min(100, next))
      maxStagePercentRef.current = clamped
      setStagePercent(clamped)
    }

    let cancelled = false
    // 재진입 시 권위 있는 현재 상태를 한 번만 가져온다 (폴링 X). WS 는 구독
    // 시점 이후 이벤트만 받기 때문에, 분석 단계 이후 (시나리오 생성 / 실행)
    // 에 MainPage 로 돌아왔을 때 cache 만으로는 stale 한 상태가 표시된다.
    qaApi
      .getPipelineState(activeReportId)
      .then((data) => {
        if (cancelled || !data) return
        if (data.status === 'COMPLETED') {
          forcePercent(100)
          setStageMessage('실행 완료')
          executeDoneNotifiedRef.current = true
          analysisDoneNotifiedRef.current = true
          setExecuteDone(true)
          setAnalysisDone(true)
          return
        }
        if (data.status === 'FAILED' || data.status === 'CANCELLED') {
          forcePercent(100)
          setStageMessage(
            data.failure_reason ||
              (data.status === 'CANCELLED' ? '취소됨' : '실패'),
          )
          return
        }
        if (data.status === 'READY_TO_EXECUTE') {
          // 시나리오 확인 — 사용자 액션 필요. detailMessage("검증 및 준비")보다 우선 표시.
          advanceStage(
            STATUS_PHASE.READY_TO_EXECUTE.percent,
            STATUS_PHASE.READY_TO_EXECUTE.message,
          )
          analysisDoneNotifiedRef.current = true
          setAnalysisDone(true)
          return
        }
        const spec = resolvePhase(data.status, data.detail_stage)
        if (spec) {
          advanceStage(spec.percent, data.detail_message || spec.message)
        } else if (data.detail_message) {
          setStageMessage(data.detail_message)
        }
      })
      .catch(() => {
        // 스냅샷 없으면 WS 이벤트만으로 진행
      })

    const handleEvent = (event: QaWsEvent) => {
      if (event.eventType === 'SCENARIO_GENERATE_DONE') {
        setAnalysisDone(true)
        // 시나리오 검토 대기 단계로 진입 — 60% 로 끌어올린다.
        bumpPercent(STATUS_PHASE.READY_TO_EXECUTE.percent)
        setStageMessage(STATUS_PHASE.READY_TO_EXECUTE.message)
        // /analysis 로 다시 들어왔을 때 버튼이 "시나리오 보기" 로 보이도록
        // scenarioReady 플래그만 머지한다. percent/eta 는 AnalysisPage 가
        // 자체적으로 채우므로 여기서 덮어쓰지 않는다 — MainPage 의 progress
        // 계산에 영향을 주지 않기 위함.
        try {
          const key = `autoqa.analysis.${activeReportId}`
          const existing = sessionStorage.getItem(key)
          const merged = {
            ...(existing ? JSON.parse(existing) : {}),
            scenarioReady: true,
          }
          sessionStorage.setItem(key, JSON.stringify(merged))
        } catch {
          // ignore
        }
        return
      }
      if (event.eventType === 'QA_EXECUTE_DONE') {
        const data = event.data as QaExecuteDoneData | undefined
        if (data) setExecuteSummary(data)
        setExecuteDone(true)
        forcePercent(100)
        setStageMessage('실행 완료')
        return
      }
      if (event.eventType === 'QA_EXECUTE_FAILED') {
        const data = event.data as QaExecuteFailedData | undefined
        setExecuteError(data?.errorMessage ?? event.message ?? 'QA 실행 실패')
        setExecuteDone(true)
        forcePercent(100)
        setStageMessage(data?.errorMessage ?? event.message ?? 'QA 실행 실패')
        return
      }
      // detail_stage 페이로드는 모든 토픽(page-discover/scenario-generate/execute)에
      // 공통으로 흐른다. 프론트 매핑이 있으면 사용, 없으면 detail_message 만 갱신.
      const detail = event.data as PipelineDetailStageData | null
      if (detail && typeof detail.detailStage === 'string') {
        if (detail.status === 'READY_TO_EXECUTE') {
          setAnalysisDone(true)
          advanceStage(
            STATUS_PHASE.READY_TO_EXECUTE.percent,
            STATUS_PHASE.READY_TO_EXECUTE.message,
          )
          return
        }
        const spec = DETAIL_STAGE_PHASE[detail.detailStage]
        if (spec) {
          advanceStage(spec.percent, detail.detailMessage || spec.message)
          return
        }
        if (typeof detail.detailMessage === 'string' && detail.detailMessage) {
          setStageMessage(detail.detailMessage)
        }
      }
    }

    // QA 실행 단계의 세분화된 진행률은 playwright realtime 이벤트의
    // progress.percent(0..100) 로 채운다. 전체 진행률 70..95 구간에 매핑.
    const handlePlaywrightEvent = (event: PlaywrightRealtimeEvent) => {
      if (event.stage !== 'execute') return
      const progress = event.progress
      if (!progress || typeof progress.percent !== 'number') return
      bumpPercent(executeProgressToOverall(progress.percent))
      if (
        progress.scope === 'overall' &&
        typeof progress.current === 'number' &&
        typeof progress.total === 'number' &&
        progress.total > 0
      ) {
        setStageMessage(
          `QA 실행 중 · ${progress.current}/${progress.total} 스텝`,
        )
      }
    }

    const client = connectQaSocket(activeReportId, {
      onPageDiscover: handleEvent,
      onScenarioGenerate: handleEvent,
      onExecute: handleEvent,
      onPlaywrightEvent: handlePlaywrightEvent,
    })
    return () => {
      cancelled = true
      client.deactivate()
    }
  }, [isRunning, activeReportId])

  // Persist hero progress to sessionStorage so refresh keeps the visible state
  useEffect(() => {
    if (!isRunning || !activeReportId) return
    try {
      sessionStorage.setItem(
        `autoqa.progress.${activeReportId}`,
        JSON.stringify({
          stageMessage,
          stagePercent,
          url: activeEntry?.url ?? fallbackUrl ?? undefined,
          startedAtMs: activeEntry?.createdAtMs ?? fallbackStartMs ?? undefined,
        }),
      )
    } catch {
      // ignore quota errors
    }
  }, [
    isRunning,
    activeReportId,
    stageMessage,
    stagePercent,
    activeEntry,
    fallbackUrl,
    fallbackStartMs,
  ])

  // Resync from sessionStorage when window regains focus (covers AnalysisPage clearing the key)
  useEffect(() => {
    const sync = () => setActiveReportId(sessionStorage.getItem(REPORT_ID_KEY))
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  // Close month picker on outside click / Escape
  useEffect(() => {
    if (!pickerOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (datePickerRef.current && !datePickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false)
    }
    document.addEventListener('click', onDocClick)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('click', onDocClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [pickerOpen])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries
      .filter((e) => {
        const matchSearch = !q || e.url.toLowerCase().includes(q)
        const matchMonth = !monthFilter || e.isoMonth === monthFilter
        return matchSearch && matchMonth
      })
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
  }, [entries, search, monthFilter])

  const counterText =
    search.trim() || monthFilter
      ? `검색 결과 ${filtered.length}건`
      : `총 ${entries.length}건`

  const onOpenAuthModal = () => {
    const trimmed = url.trim()
    if (!trimmed || starting) return
    if (!URL_PATTERN.test(trimmed)) {
      setStartError('http:// 또는 https:// 로 시작하는 URL을 입력해주세요.')
      return
    }
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      void Notification.requestPermission().catch(() => undefined)
    }
    setStartError(null)
    setAuthId('')
    setAuthPw('')
    setAuthMsg(null)
    setAuthPrompt('')
    setAuthModalOpen(true)
  }

  const onCloseAuthModal = () => {
    if (starting) return
    setAuthModalOpen(false)
  }

  const onSubmitAuth = async () => {
    if (starting) return
    const trimmed = url.trim()
    setStarting(true)
    setStartError(null)
    setAuthMsg(null)
    try {
      const promptTrimmed = authPrompt.trim()
      const idTrimmed = authId.trim()
      const hasCredentials = idTrimmed.length > 0 && authPw.length > 0
      const res = await qaApi.start({
        page_url: trimmed,
        ...(promptTrimmed ? { user_prompt: promptTrimmed } : {}),
        ...(hasCredentials
          ? { credentials: { username: idTrimmed, password: authPw } }
          : {}),
      })
      sessionStorage.setItem(REPORT_ID_KEY, res.report_id)
      // Seed progress cache so the hero card shows URL + elapsed even before
      // the report appears in the /reports list.
      try {
        sessionStorage.setItem(
          `autoqa.progress.${res.report_id}`,
          JSON.stringify({
            stageMessage: '분석 시작 중',
            stagePercent: 0,
            url: trimmed,
            startedAtMs: Date.now(),
          }),
        )
      } catch {
        // ignore quota errors
      }
      setFallbackUrl(trimmed)
      setFallbackStartMs(Date.now())
      setActiveReportId(res.report_id)
      setAuthModalOpen(false)
      navigate('/analysis', {
        state: { url: trimmed, reportId: res.report_id },
      })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'QA 분석을 시작하지 못했습니다.'
      setAuthMsg(msg)
      setStartError(msg)
    } finally {
      setStarting(false)
    }
  }

  const monthDisplay = (() => {
    if (!monthFilter) return '전체 기간'
    const [y, m] = monthFilter.split('-').map(Number)
    return `${y}년 ${m}월`
  })()

  const togglePicker = () => {
    if (!pickerOpen && monthFilter) {
      const [y] = monthFilter.split('-').map(Number)
      setPickerYear(y)
    }
    setPickerOpen((v) => !v)
  }

  const selectMonth = (year: number, month: number) => {
    setMonthFilter(`${year}-${pad2(month)}`)
    setPickerOpen(false)
  }

  const clearMonth = () => {
    setMonthFilter('')
    setPickerOpen(false)
  }

  const today = new Date()
  const curY = today.getFullYear()
  const curM = today.getMonth() + 1

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      {/* HERO — 진행 중일 땐 진행 카드, 아니면 URL 입력 */}
      {isRunning ? (
        <Card padding="none" className="mb-5 px-12 py-12 max-md:px-6 max-md:py-8">
          <h1 className="mb-4 text-4xl font-bold leading-snug tracking-[-0.02em] text-white max-md:text-2xl">
            <span className="text-accent">QA 진행 중</span>입니다
          </h1>
          <p className="mb-8 text-lg font-medium leading-relaxed tracking-[0.01em] text-ink-soft max-md:text-base">
            대상 사이트를 분석하고 있습니다. 진행 상황은 실행 페이지에서 확인하세요.
          </p>

          <div className="qa-running-box">
            <div className="qa-running-status">
              <div className="qa-running-pulse" aria-hidden />
              <div className="qa-running-info">
                <div className="qa-running-url">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    aria-hidden
                    style={{ width: 18, height: 18, color: 'rgba(180,220,255,0.7)' }}
                  >
                    <path
                      d="M9.5 14.5C10.5 15.5 12.5 15.5 13.5 14.5L17 11C18.5 9.5 18.5 7.5 17 6C15.5 4.5 13.5 4.5 12 6L11 7"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M14.5 9.5C13.5 8.5 11.5 8.5 10.5 9.5L7 13C5.5 14.5 5.5 16.5 7 18C8.5 19.5 10.5 19.5 12 18L13 17"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span
                    className="qa-running-url-text"
                    title="QA 진행 중"
                  >
                    QA 진행 중
                  </span>
                </div>
                <div className="qa-running-progress">
                  <span className="qa-running-stage">{stageMessage}</span>
                  <span className="qa-running-sep">·</span>
                  <span>
                    경과{' '}
                    {(() => {
                      const start = activeEntry?.createdAtMs ?? fallbackStartMs
                      return start ? formatElapsed(now - start) : '00:00'
                    })()}
                  </span>
                  <span className="qa-running-sep">·</span>
                  <span>{stagePercent}%</span>
                </div>
              </div>
            </div>

            <div className="qa-running-actions">
              <Button
                variant="ghost"
                onClick={async () => {
                  if (!activeReportId) return
                  const stateArg = {
                    url: activeEntry?.url ?? '',
                    reportId: activeReportId,
                  }
                  // pipeline status 에 따라 알맞은 단계 페이지로. 실패 시 /analysis fallback.
                  try {
                    const ps = await qaApi.getPipelineState(activeReportId)
                    if (ps.status === 'EXECUTING') {
                      navigate(`/qa/progress/${activeReportId}`)
                      return
                    }
                    if (ps.status === 'COMPLETED') {
                      navigate(`/qa/result/${activeReportId}`)
                      return
                    }
                    if (ps.status === 'READY_TO_EXECUTE') {
                      navigate('/qa/scenario', { state: stateArg })
                      return
                    }
                    // PAGE_ANALYZING / SCENARIO_GENERATING / FAILED / CANCELLED
                    navigate('/analysis', { state: stateArg })
                  } catch {
                    navigate('/analysis', { state: stateArg })
                  }
                }}
              >
                진행 상황 보기 →
              </Button>
            </div>
          </div>

          <div className="qa-running-bar">
            <div
              className="qa-running-bar-fill"
              style={{ width: `${stagePercent}%`, transition: 'width 0.4s ease' }}
            />
          </div>
        </Card>
      ) : (
        <Card padding="none" className="mb-5 px-12 py-12 max-md:px-6 max-md:py-8">
          <h1 className="mb-4 text-4xl font-bold leading-snug tracking-[-0.02em] text-white max-md:text-2xl">
            URL을 지정하면 <span className="text-accent">AutoQA</span>가 나머지를 맡습니다
          </h1>
          <p className="mb-8 text-lg font-medium leading-relaxed tracking-[0.01em] text-ink-soft max-md:text-base">
            대상 주소를 입력하세요. 자율 시나리오가 생성되고, QA가 실행되며, 보고서가 반환됩니다.
          </p>

          <div
            className={[
              'flex items-stretch gap-2 rounded-2xl p-1.5 backdrop-blur-glass',
              'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_2px_1px_-1px_rgba(255,255,255,0.55),inset_16px_0_30px_-16px_rgba(255,255,255,0.22),inset_-16px_0_30px_-16px_rgba(255,255,255,0.22),inset_0_-2px_1px_-1px_rgba(180,220,255,0.3)]',
            ].join(' ')}
          >
            <div className="flex items-center gap-2 px-5 text-lg font-semibold tracking-[0.08em] text-accent max-md:text-base">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" aria-hidden>
                <path
                  d="M9.5 14.5C10.5 15.5 12.5 15.5 13.5 14.5L17 11C18.5 9.5 18.5 7.5 17 6C15.5 4.5 13.5 4.5 12 6L11 7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M14.5 9.5C13.5 8.5 11.5 8.5 10.5 9.5L7 13C5.5 14.5 5.5 16.5 7 18C8.5 19.5 10.5 19.5 12 18L13 17"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span>대상</span>
            </div>
            <input
              type="text"
              value={url}
              onChange={(e) => {
                setUrl(e.target.value)
                if (startError) setStartError(null)
              }}
              placeholder="https://your-service.com"
              className="flex-1 bg-transparent px-3 py-4 text-xl font-medium tracking-[0.01em] text-white outline-none placeholder:font-normal placeholder:text-[rgba(200,225,255,0.4)] max-md:text-base"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && url.trim()) onOpenAuthModal()
              }}
              disabled={starting}
            />
            <Button
              variant="primary"
              onClick={onOpenAuthModal}
              disabled={!url.trim() || starting}
              className="!px-8"
            >
              {starting ? '시작 중...' : '분석 시작'}
            </Button>
          </div>
          {startError && (
            <p className="mt-3 text-sm font-medium text-status-err">{startError}</p>
          )}
        </Card>
      )}

      {/* HISTORY SECTION */}
      <section className="mt-2">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-6">
          <div className="flex flex-col gap-1">
            <h2 className="text-2xl font-extrabold tracking-[-0.01em] text-white max-md:text-xl">
              QA 완료 내역
            </h2>
            <span className="font-mono text-sm font-semibold tracking-[0.06em] text-ink-soft">
              {counterText}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3.5">
            {/* 검색 */}
            <div
              className={[
                'relative flex w-80 max-w-full items-center rounded-2xl backdrop-blur-glass transition-shadow duration-200',
                'shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18),inset_0_2px_1px_-1px_rgba(255,255,255,0.55),inset_12px_0_24px_-12px_rgba(255,255,255,0.2),inset_-12px_0_24px_-12px_rgba(255,255,255,0.2),inset_0_-2px_1px_-1px_rgba(180,220,255,0.3)]',
                'focus-within:shadow-[inset_0_0_0_1px_rgba(180,220,255,0.5),inset_0_2px_1px_-1px_rgba(255,255,255,0.85),inset_14px_0_28px_-14px_rgba(180,220,255,0.35),inset_-14px_0_28px_-14px_rgba(180,220,255,0.35),inset_0_-2px_1px_-1px_rgba(200,230,255,0.5),0_0_28px_rgba(140,205,255,0.18)]',
              ].join(' ')}
            >
              <svg
                className="ml-4 h-4 w-4 shrink-0 text-ink-mute"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden
              >
                <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2" />
                <line
                  x1="16.5"
                  y1="16.5"
                  x2="21"
                  y2="21"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="URL 또는 날짜로 검색"
                className="flex-1 bg-transparent px-2 py-3 text-sm font-medium tracking-[0.01em] text-white outline-none placeholder:font-normal placeholder:text-[rgba(200,225,255,0.4)]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="검색어 지우기"
                  className="px-3.5 py-1.5 text-sm font-semibold text-ink-mute transition-[color,transform] duration-200 hover:scale-110 hover:text-white"
                >
                  ✕
                </button>
              )}
            </div>

            {/* 월 단위 날짜 필터 */}
            <div ref={datePickerRef} className={['hist-date', monthFilter ? 'has-value' : 'is-empty', pickerOpen ? 'open' : ''].filter(Boolean).join(' ')}>
              <button
                type="button"
                className="hist-date-trigger"
                onClick={togglePicker}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
              >
                <svg className="hist-date-icon" viewBox="0 0 24 24" fill="none" aria-hidden>
                  <rect x="4" y="6" width="16" height="14" rx="2" stroke="currentColor" strokeWidth="2" />
                  <line x1="4" y1="10" x2="20" y2="10" stroke="currentColor" strokeWidth="2" />
                  <line x1="9" y1="3" x2="9" y2="7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  <line x1="15" y1="3" x2="15" y2="7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <span className="hist-date-display">{monthDisplay}</span>
              </button>
              {monthFilter && (
                <button
                  type="button"
                  className="hist-date-clear"
                  onClick={(e) => {
                    e.stopPropagation()
                    clearMonth()
                  }}
                  aria-label="날짜 필터 지우기"
                >
                  ✕
                </button>
              )}

              {pickerOpen && (
                <div className="month-picker show" role="dialog">
                  <div className="mp-head">
                    <button
                      type="button"
                      className="mp-nav"
                      onClick={() => setPickerYear((y) => y - 1)}
                      aria-label="이전 연도"
                    >
                      ‹
                    </button>
                    <div className="mp-year">{pickerYear}년</div>
                    <button
                      type="button"
                      className="mp-nav"
                      onClick={() => setPickerYear((y) => y + 1)}
                      aria-label="다음 연도"
                    >
                      ›
                    </button>
                  </div>
                  <div className="mp-grid">
                    {MONTH_NAMES.map((name, i) => {
                      const m = i + 1
                      const isCurrent = pickerYear === curY && m === curM
                      const sel = monthFilter
                        ? monthFilter === `${pickerYear}-${pad2(m)}`
                        : false
                      const cls = ['mp-cell']
                      if (isCurrent) cls.push('current')
                      if (sel) cls.push('selected')
                      return (
                        <button
                          key={m}
                          type="button"
                          className={cls.join(' ')}
                          onClick={() => selectMonth(pickerYear, m)}
                        >
                          {name}
                        </button>
                      )
                    })}
                  </div>
                  <div className="mp-foot">
                    <button type="button" className="mp-btn-clear" onClick={clearMonth}>
                      초기화
                    </button>
                    <button
                      type="button"
                      className="mp-btn-this"
                      onClick={() => selectMonth(curY, curM)}
                    >
                      이번 달
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CARD GRID */}
        <div>
        {loading ? (
          <div className="flex items-center justify-center gap-3.5 py-16 font-mono text-sm font-medium tracking-wider text-ink-mute">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
            <span>불러오는 중...</span>
          </div>
        ) : error ? (
          <div className="mt-6 flex flex-col items-center gap-3.5 px-8 py-16">
            <p className="text-xl font-bold text-status-err">불러오기 실패</p>
            <p className="text-sm font-medium text-ink-mute">{error}</p>
          </div>
        ) : filtered.length > 0 ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 pb-2">
            {filtered.map((e) => {
              const issueClass = e.issues > 0 ? 'err' : 'ok'
              return (
                <Card
                  key={e.id}
                  padding="none"
                  className="cursor-pointer px-7 py-6 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-glass-hover"
                  onClick={() => {
                    console.log('[MainPage] navigate to QA result, reportId =', e.id, 'entry =', e)
                    navigate(`/qa/result/${e.id}`)
                  }}
                >
                  <div className="mb-3.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold tracking-wide text-ink-dim">
                      {e.date}
                    </span>
                  </div>
                  <div
                    title={e.url}
                    className="mb-4 truncate font-mono text-base font-semibold text-white"
                  >
                    {e.url}
                  </div>
                  <div className="flex items-center justify-between gap-3.5">
                    <div className="flex gap-5 font-mono text-sm font-medium text-ink-soft">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-mute">
                          소요 시간
                        </span>
                        <span className="text-base font-bold text-white">{e.duration}</span>
                      </div>
                      <div className="flex flex-col gap-0.5">
                        <span className="text-xs font-semibold uppercase tracking-[0.1em] text-ink-mute">
                          이슈
                        </span>
                        <span
                          className={[
                            'text-base font-bold',
                            issueClass === 'err' ? 'text-status-err' : 'text-status-ok',
                          ].join(' ')}
                        >
                          {e.issues}
                          <span className="ml-0.5 text-xs font-semibold text-ink-mute">
                            /{e.total}
                          </span>
                        </span>
                      </div>
                    </div>
                    <span
                      className="text-xl text-ink-mute transition-[transform,color] duration-200 group-hover:translate-x-1 group-hover:text-white"
                      aria-hidden
                    >
                      ›
                    </span>
                  </div>
                </Card>
              )
            })}
          </div>
        ) : (
          <div className="mt-6 flex flex-col items-center gap-3.5 px-8 py-16">
            <svg
              className="h-16 w-16 text-[rgba(200,225,255,0.4)]"
              viewBox="0 0 48 48"
              fill="none"
              aria-hidden
            >
              <circle cx="22" cy="22" r="14" stroke="currentColor" strokeWidth="2.5" opacity="0.5" />
              <line
                x1="32"
                y1="32"
                x2="42"
                y2="42"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity="0.5"
              />
            </svg>
            <p className="text-xl font-bold text-ink-soft">
              {entries.length === 0 ? 'QA 기록이 없습니다' : '검색 결과 없음'}
            </p>
            <p className="text-sm font-medium text-ink-mute">
              {entries.length === 0
                ? '위에서 URL을 입력하고 분석을 시작해보세요'
                : '다른 키워드를 시도하거나 필터를 변경해보세요'}
            </p>
          </div>
        )}
        </div>
      </section>

      {authModalOpen && (
        <TargetSiteAuthModal
          authId={authId}
          authPw={authPw}
          authMsg={authMsg}
          authPrompt={authPrompt}
          submitting={starting}
          onChangeId={setAuthId}
          onChangePw={setAuthPw}
          onChangePrompt={setAuthPrompt}
          onClose={onCloseAuthModal}
          onSubmit={onSubmitAuth}
        />
      )}
    </div>
  )
}

interface TargetSiteAuthModalProps {
  authId: string
  authPw: string
  authMsg: string | null
  authPrompt: string
  submitting: boolean
  onChangeId: (v: string) => void
  onChangePw: (v: string) => void
  onChangePrompt: (v: string) => void
  onClose: () => void
  onSubmit: () => void
}

const PROMPT_MAX = 100

function TargetSiteAuthModal({
  authId,
  authPw,
  authMsg,
  authPrompt,
  submitting,
  onChangeId,
  onChangePw,
  onChangePrompt,
  onClose,
  onSubmit,
}: TargetSiteAuthModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, submitting])

  return (
    <div
      className="modal-bg show auth-target-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div className="glass modal pw-modal" role="dialog" aria-modal>
        <div className="modal-head">
          <div>
            <div className="modal-title">추가 정보 입력</div>
            <div className="pw-modal-sub">
              계정 정보나 추가 프롬프트가 있다면 입력해주세요
            </div>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            disabled={submitting}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="pw-form">
          <div className="auth-account-group">
            <div className="auth-account-head">
              <span className="auth-account-title">계정</span>
              <span className="auth-prompt-optional">선택</span>
            </div>
            <div className="field">
              <label>아이디</label>
              <input
                className="input"
                type="text"
                value={authId}
                onChange={(e) => onChangeId(e.target.value)}
                placeholder="대상 사이트 아이디"
                disabled={submitting}
              />
            </div>
            <div className="field">
              <label>비밀번호</label>
              <input
                className="input"
                type="password"
                value={authPw}
                onChange={(e) => onChangePw(e.target.value)}
                placeholder="대상 사이트 비밀번호"
                disabled={submitting}
              />
            </div>
          </div>

          <div className="field auth-prompt-field">
            <label>
              추가 프롬프트
              <span className="auth-prompt-optional">선택</span>
              <span
                className={[
                  'auth-prompt-counter',
                  authPrompt.length >= PROMPT_MAX
                    ? 'at-limit'
                    : authPrompt.length >= 80
                      ? 'near-limit'
                      : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {authPrompt.length}/{PROMPT_MAX}
              </span>
            </label>
            <textarea
              className="input auth-prompt-input"
              rows={3}
              maxLength={PROMPT_MAX}
              value={authPrompt}
              onChange={(e) => onChangePrompt(e.target.value)}
              placeholder="QA 시 특별히 고려할 점이 있다면 입력하세요. (예: 결제 관련 시나리오는 제외)"
              disabled={submitting}
            />
          </div>

          {authMsg && <div className="pw-msg error show">{authMsg}</div>}

          <button
            type="button"
            className="btn primary"
            onClick={onSubmit}
            disabled={submitting}
            style={{ width: '100%', marginTop: 8 }}
          >
            {submitting ? '시작 중...' : '시작'}
          </button>
        </div>
      </div>
    </div>
  )
}
