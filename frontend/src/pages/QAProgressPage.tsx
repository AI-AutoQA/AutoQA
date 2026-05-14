import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  connectQaSocket,
  REPORT_ID_KEY,
  type PlaywrightRealtimeEvent,
  type QaExecuteDoneData,
  type QaExecuteFailedData,
  type QaLogEntry,
  type QaWsEvent,
} from '@/api/qaWs'
import {
  qaApi,
  type ScenarioItem,
  type StepView,
  type StepViewType,
} from '@/api/qaApi'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

type ScenarioStatus = 'pending' | 'running' | 'pass' | 'warn' | 'err'

interface ScenarioState {
  scenarioId: string
  title: string
  url: string
  steps: StepView[]
  status: ScenarioStatus
  completedSteps: number
  currentStepIdx: number | null
  durationMs: number | null
  videoUrl: string | null
}

interface PageGroup {
  url: string
  scenarios: ScenarioState[]
}

interface LogEntry {
  time: string
  text: string
  cls: '' | 'ok' | 'warn' | 'info'
}

interface ProgressLocationState {
  reportId?: string
  url?: string
}

const STEP_TYPE_LABELS: Record<string, string> = {
  goto: 'GOTO',
  click: 'CLICK',
  fill: 'FILL',
  press: 'PRESS',
  select: 'SELECT',
  check: 'CHECK',
  uncheck: 'UNCHECK',
  waitFor: 'WAIT',
  scrollToElement: 'SCROLL→',
  scroll: 'SCROLL',
  expect: 'EXPECT',
  capture: 'CAPTURE',
}

function stepTypeLabel(type: StepViewType): string {
  return STEP_TYPE_LABELS[type] ?? String(type).toUpperCase()
}

function stepDescription(step: StepView): string {
  switch (step.type) {
    case 'goto':
      return step.url ? `${step.url} 로 이동` : '페이지 이동'
    case 'click':
      return '요소 클릭'
    case 'fill':
      return step.value ? `값 입력 "${step.value}"` : '값 입력'
    case 'press':
      return step.key ? `키 입력 "${step.key}"` : '키 입력'
    case 'select':
      return step.value ? `옵션 선택 "${step.value}"` : '옵션 선택'
    case 'check':
      return '체크'
    case 'uncheck':
      return '체크 해제'
    case 'waitFor':
      return step.kind ? `대기 (${step.kind})` : '대기'
    case 'scroll':
    case 'scrollToElement':
      return '스크롤'
    case 'expect':
      return step.matcher
        ? step.value != null
          ? `검증 · ${step.matcher} → ${step.value}`
          : `검증 · ${step.matcher}`
        : '검증'
    case 'capture':
      return step.kind ? `캡처 (${step.kind})` : '캡처'
    default:
      return String(step.type)
  }
}

function stepMeta(step: StepView): string {
  const bits: string[] = []
  if (step.url) bits.push(step.url)
  if (step.value) bits.push(`value="${step.value}"`)
  if (step.key) bits.push(`key=${step.key}`)
  if (step.matcher) bits.push(step.matcher)
  if (step.kind) bits.push(step.kind)
  return bits.join(' · ') || '—'
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function formatElapsed(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00:00'
  return `${pad2(Math.floor(seconds / 3600))}:${pad2(Math.floor(seconds / 60) % 60)}:${pad2(
    seconds % 60,
  )}`
}

function elapsedShort(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60).slice(0, 2)}.00`
}

function scenarioUrl(s: { steps: StepView[] }): string {
  const firstGoto = s.steps.find((step) => step.type === 'goto' && !!step.url)
  return firstGoto?.url ?? '—'
}

// PlaywrightStatus → ScenarioStatus 매핑
function mapStatus(status: string | undefined): ScenarioStatus | null {
  if (!status) return null
  const s = status.toUpperCase()
  if (s === 'RUNNING') return 'running'
  if (s === 'PASSED') return 'pass'
  if (s === 'PARTIAL') return 'warn'
  if (s === 'FAILED' || s === 'ERROR' || s === 'BLOCKED' || s === 'SKIPPED') return 'err'
  return null
}

// 객체를 재귀적으로 훑어서 영상 URL 같이 생긴 문자열을 찾는다.
// (백엔드가 어떤 키로 내려주는지 확정 안 됐기 때문에 brute-force 탐색)
function findVideoUrlDeep(
  obj: unknown,
  path: string[] = [],
  depth = 0,
): { url: string; path: string } | null {
  if (depth > 6) return null
  if (obj == null) return null
  if (typeof obj === 'string') {
    const looksLikeVideo =
      /\.(mp4|webm|mov|m4v)(\?|$)/i.test(obj) ||
      // S3 presigned 영상은 보통 키 이름이나 path에 video 가 들어감
      /(^https?:\/\/).*(video|recording|s3.*amazonaws|playwright).*\.(mp4|webm|mov)/i.test(
        obj,
      )
    if (looksLikeVideo) return { url: obj, path: path.join('.') }
    return null
  }
  if (typeof obj !== 'object') return null
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      const hit = findVideoUrlDeep(obj[i], [...path, `[${i}]`], depth + 1)
      if (hit) return hit
    }
    return null
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const hit = findVideoUrlDeep(v, [...path, k], depth + 1)
    if (hit) return hit
  }
  return null
}

// realtime event 에서 비디오 URL 추출. 알려진 키 먼저 시도, 못 찾으면 deep search.
function extractVideoUrl(
  event: PlaywrightRealtimeEvent,
): { url: string; source: string } | null {
  // 알려진 후보 키들
  const candidates: Array<[string, unknown]> = [
    ['artifacts.videoUrl', event.artifacts?.videoUrl],
    ['artifacts.video', event.artifacts?.video],
    ['artifacts.scenarioVideoUrl', event.artifacts?.scenarioVideoUrl],
    ['artifacts.presignedVideoUrl', event.artifacts?.presignedVideoUrl],
    ['artifacts.videoPresignedUrl', event.artifacts?.videoPresignedUrl],
    ['artifacts.recordingUrl', event.artifacts?.recordingUrl],
    [
      'scenario.videoUrl',
      (event.scenario as unknown as { videoUrl?: unknown } | undefined)
        ?.videoUrl,
    ],
    [
      'scenario.scenarioVideoUrl',
      (
        event.scenario as unknown as
          | { scenarioVideoUrl?: unknown }
          | undefined
      )?.scenarioVideoUrl,
    ],
  ]
  for (const [key, v] of candidates) {
    if (typeof v === 'string' && v.length > 0) {
      return { url: v, source: key }
    }
  }
  // 못 찾으면 event 전체를 deep search
  const deep = findVideoUrlDeep(event)
  if (deep) return { url: deep.url, source: `deep:${deep.path}` }
  return null
}

export default function QAProgressPage() {
  const { jobId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const locState = (location.state ?? {}) as ProgressLocationState
  const reportId = jobId ?? locState.reportId ?? null

  const [scenarios, setScenarios] = useState<ScenarioState[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [executeError, setExecuteError] = useState<string | null>(null)
  const [executeSummary, setExecuteSummary] = useState<QaExecuteDoneData | null>(null)
  const [completed, setCompleted] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [expandedUrls, setExpandedUrls] = useState<Set<string>>(() => new Set())
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null)
  const [currentScenarioId, setCurrentScenarioId] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const startedAtRef = useRef<number>(Date.now())
  const userSelectedRef = useRef(false)
  const notifiedRef = useRef(false)
  // 시나리오별 REST /scenarios/:id 조회를 1회만 수행하도록 중복 방지
  const videoFetchedRef = useRef<Set<string>>(new Set())
  // 최신 scenarios 를 setState updater 밖에서 읽기 위한 미러
  const scenariosRef = useRef<ScenarioState[]>([])
  useEffect(() => {
    scenariosRef.current = scenarios
  }, [scenarios])

  // 시나리오가 terminal 상태가 되면 REST 로 scenarioVideoUrl 을 가져온다.
  // 실시간 WS 이벤트의 artifacts 에는 S3 업로드 완료 시점 차이로 video URL 이
  // 누락되는 경우가 많아서 REST 가 권위 있는 소스.
  const fetchScenarioVideo = (scenarioId: string) => {
    if (!scenarioId) return
    if (videoFetchedRef.current.has(scenarioId)) return
    videoFetchedRef.current.add(scenarioId)
    // eslint-disable-next-line no-console
    console.log('[QA VIDEO DEBUG] → REST fetch /scenarios/:id', { scenarioId })
    qaApi
      .getScenario(scenarioId)
      .then((detail) => {
        // eslint-disable-next-line no-console
        console.log('[QA VIDEO DEBUG] ← REST response', {
          scenarioId,
          scenarioVideoUrl: detail.scenarioVideoUrl,
          scenarioStatus: detail.scenarioStatus,
          detail,
        })
        if (!detail.scenarioVideoUrl) {
          // eslint-disable-next-line no-console
          console.warn('[QA VIDEO DEBUG] REST 응답에 영상 URL 없음', {
            scenarioId,
          })
          // 다음 기회(QA_EXECUTE_DONE 백필 등)에 다시 시도 가능하도록 해제
          videoFetchedRef.current.delete(scenarioId)
          return
        }
        setScenarios((prev) =>
          prev.map((s) =>
            s.scenarioId === scenarioId && !s.videoUrl
              ? { ...s, videoUrl: detail.scenarioVideoUrl }
              : s,
          ),
        )
      })
      .catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.warn('[QA VIDEO DEBUG] REST fetch 실패', { scenarioId, err })
        videoFetchedRef.current.delete(scenarioId)
      })
  }

  // ============ 새로고침 대응 — Redis 스냅샷으로 현재 단계 복구 (스펙 §14) ============
  useEffect(() => {
    if (!reportId) return
    let cancelled = false
    qaApi
      .getPipelineState(reportId)
      .then((data) => {
        if (cancelled) return
        const createdMs = Date.parse(data.created_at)
        if (Number.isFinite(createdMs)) startedAtRef.current = createdMs
        if (data.status === 'COMPLETED') {
          // 이미 끝난 작업에 다시 들어왔으면 곧장 결과 페이지로.
          navigate(`/qa/result/${reportId}`, { replace: true })
        } else if (data.status === 'FAILED' || data.status === 'CANCELLED') {
          setExecuteError(data.failure_reason ?? 'QA 실행이 중단되었습니다.')
          setCompleted(true)
        }
      })
      .catch(() => {
        // 스냅샷 없으면 WS 이벤트만으로 진행
      })
    return () => {
      cancelled = true
    }
  }, [reportId, navigate])

  // ============ Initial scenario list ============
  useEffect(() => {
    if (!reportId) {
      navigate('/main', { replace: true })
      return
    }
    let cancelled = false
    qaApi
      .getScenariosPreview(reportId)
      .then((data) => {
        if (cancelled) return
        const initial: ScenarioState[] = data.scenarios.map((s: ScenarioItem) => ({
          scenarioId: s.scenarioId,
          title: s.title,
          url: scenarioUrl(s),
          steps: s.steps,
          status: 'pending',
          completedSteps: 0,
          currentStepIdx: null,
          durationMs: null,
          videoUrl: null,
        }))
        setScenarios(initial)
        // 첫 페이지 URL은 펼친 상태로 시작
        const firstUrl = initial[0]?.url
        if (firstUrl) setExpandedUrls(new Set([firstUrl]))
        if (initial[0]) setSelectedScenarioId(initial[0].scenarioId)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setLoadError(
          e instanceof Error ? e.message : '시나리오 목록을 불러오지 못했습니다.',
        )
      })
    return () => {
      cancelled = true
    }
  }, [reportId, navigate])

  // ============ Elapsed timer ============
  useEffect(() => {
    if (completed) return
    const id = window.setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)),
      1000,
    )
    return () => window.clearInterval(id)
  }, [completed])

  // ============ WebSocket subscription ============
  useEffect(() => {
    if (!reportId) return

    const pushLog = (text: string, cls: LogEntry['cls'] = '') => {
      setLogs((prev) => [
        ...prev,
        { time: `${pad2(Math.floor(elapsed / 60))}:${pad2(elapsed % 60)}`, text, cls },
      ])
    }

    const handleExecute = (event: QaWsEvent) => {
      // eslint-disable-next-line no-console
      console.log('[QA VIDEO DEBUG] execute channel event:', {
        eventType: event.eventType,
        data: event.data,
        dataKeys:
          event.data && typeof event.data === 'object'
            ? Object.keys(event.data as object)
            : [],
      })
      switch (event.eventType) {
        case 'EXECUTE_STARTED':
          pushLog('▸ QA 실행 시작', 'info')
          break
        case 'QA_EXECUTE_DONE': {
          const data = event.data as QaExecuteDoneData | undefined
          if (data) setExecuteSummary(data)
          setCompleted(true)
          pushLog('✓ 실행 완료', 'ok')
          // pending 또는 running 상태로 남은 시나리오는 종료 처리
          setScenarios((prev) =>
            prev.map((s) => (s.status === 'running' ? { ...s, status: 'pass' } : s)),
          )
          // 비어 있는 videoUrl 일괄 백필. ref 로 최신 목록을 읽어 사이드이펙트 분리.
          scenariosRef.current.forEach((s) => {
            if (!s.videoUrl) fetchScenarioVideo(s.scenarioId)
          })
          break
        }
        case 'QA_EXECUTE_FAILED': {
          const data = event.data as QaExecuteFailedData | undefined
          const msg = data?.errorMessage ?? event.message ?? 'QA 실행 실패'
          setExecuteError(msg)
          setCompleted(true)
          pushLog(`✗ 실행 실패 · ${msg}`, 'warn')
          break
        }
      }
    }

    const handlePlaywrightEvent = (event: PlaywrightRealtimeEvent) => {
      if (event.stage !== 'execute') return

      const sc = event.scenario
      const step = event.step

      // === DEBUG: execute 단계의 모든 realtime 이벤트 전문을 콘솔에 찍는다 ===
      // 영상 URL 이 어느 키로 오는지 확인하기 위함.
      // eslint-disable-next-line no-console
      console.log('[QA VIDEO DEBUG] playwright event (execute):', {
        eventType: event.eventType,
        status: event.status,
        scenarioId: sc?.scenarioId,
        scenarioStatus: sc?.status,
        hasArtifacts: !!event.artifacts,
        artifactsKeys: event.artifacts ? Object.keys(event.artifacts) : [],
        artifacts: event.artifacts,
        scenarioKeys: sc ? Object.keys(sc as object) : [],
        scenarioFull: sc,
        eventFullKeys: Object.keys(event as object),
      })

      // 시나리오 상태 갱신
      if (sc?.scenarioId) {
        const sid = String(sc.scenarioId)
        const nextStatus = mapStatus(sc.status ?? event.status)
        const videoHit = extractVideoUrl(event)
        if (videoHit) {
          // eslint-disable-next-line no-console
          console.log('[QA VIDEO DEBUG] ✓ video url found:', {
            scenarioId: sid,
            source: videoHit.source,
            url: videoHit.url,
          })
        } else if (
          nextStatus === 'pass' ||
          nextStatus === 'warn' ||
          nextStatus === 'err'
        ) {
          // 시나리오가 끝나는 이벤트인데 video URL 이 없음 — 페이로드 덤프
          // eslint-disable-next-line no-console
          console.warn(
            '[QA VIDEO DEBUG] ✗ scenario finished but no video url in event:',
            {
              scenarioId: sid,
              status: nextStatus,
              event,
            },
          )
        }
        setScenarios((prev) => {
          const next = prev.map((s) => {
            if (s.scenarioId !== sid) return s
            return {
              ...s,
              status: nextStatus ?? s.status,
              durationMs: typeof sc.durationMs === 'number' ? sc.durationMs : s.durationMs,
              videoUrl: videoHit?.url ?? s.videoUrl,
              // 시나리오가 종료되면 모든 step 완료로 표시
              completedSteps:
                nextStatus && nextStatus !== 'running' && nextStatus !== 'pending'
                  ? s.steps.length
                  : s.completedSteps,
              currentStepIdx:
                nextStatus && nextStatus !== 'running' ? null : s.currentStepIdx,
            }
          })
          return next
        })

        if (nextStatus === 'running') {
          setCurrentScenarioId(sid)
          if (!userSelectedRef.current) setSelectedScenarioId(sid)
          // 시나리오 그룹 펼치기
          setScenarios((prev) => {
            const target = prev.find((s) => s.scenarioId === sid)
            if (target) setExpandedUrls((urls) => new Set([...urls, target.url]))
            return prev
          })
        }

        // terminal 전환 시 video URL 이 WS 에 없으면 REST 로 보강.
        if (
          (nextStatus === 'pass' || nextStatus === 'warn' || nextStatus === 'err') &&
          !videoHit?.url
        ) {
          fetchScenarioVideo(sid)
        }
      }

      // 스텝 상태 갱신
      if (step && sc?.scenarioId != null) {
        const sid = String(sc.scenarioId)
        const stepStatus = (step.status ?? '').toUpperCase()
        const idx = step.stepIndex
        setScenarios((prev) =>
          prev.map((s) => {
            if (s.scenarioId !== sid) return s
            if (stepStatus === 'RUNNING') {
              return { ...s, currentStepIdx: idx }
            }
            if (
              stepStatus === 'PASSED' ||
              stepStatus === 'FAILED' ||
              stepStatus === 'SKIPPED' ||
              stepStatus === 'PARTIAL'
            ) {
              return {
                ...s,
                completedSteps: Math.max(s.completedSteps, idx + 1),
              }
            }
            return s
          }),
        )
      }

      // 로그 한 줄 추가 (메시지 우선)
      const message = event.message ?? event.log
      if (message) {
        const cls: LogEntry['cls'] =
          event.status === 'FAILED' ||
          event.status === 'ERROR' ||
          event.status === 'BLOCKED'
            ? 'warn'
            : event.status === 'PASSED'
              ? 'ok'
              : ''
        pushLog(message, cls)
      }
    }

    const handleLog = (entry: QaLogEntry) => {
      // 영상 URL 이 로그 채널로 올 가능성 — 일단 다 찍어서 확인
      // eslint-disable-next-line no-console
      console.log('[QA VIDEO DEBUG] log entry:', entry)
      const text = entry.message?.trim() ? entry.message : entry.raw
      if (!text) return
      setLogs((prev) => [
        ...prev,
        {
          time: `${pad2(Math.floor(elapsed / 60))}:${pad2(elapsed % 60)}`,
          text: `[${entry.source}] ${text}`,
          cls: '',
        },
      ])
    }

    const client = connectQaSocket(reportId, {
      onExecute: handleExecute,
      onPlaywrightEvent: handlePlaywrightEvent,
      onLog: handleLog,
      onSubscribe: () => setExecuteError(null),
      onError: (e) => {
        // eslint-disable-next-line no-console
        console.warn('[QA-WS] error', e)
      },
    })

    return () => {
      client.deactivate()
    }
    // elapsed 의존성을 의도적으로 제외 — pushLog는 ref 기반 시간이 아니므로
    // 매 초마다 재구독이 일어나면 곤란.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportId])

  // ============ 완료/실패 시 활성 reportId 마커 정리 ============
  useEffect(() => {
    if (!completed) return
    if (typeof window === 'undefined') return
    sessionStorage.removeItem(REPORT_ID_KEY)
    if (reportId) {
      sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
      sessionStorage.removeItem(`autoqa.progress.${reportId}`)
      sessionStorage.removeItem(`autoqa.graph.${reportId}`)
    }
  }, [completed, reportId])

  // ============ Desktop notification ============
  useEffect(() => {
    if (!completed) return
    if (notifiedRef.current) return
    if (typeof window === 'undefined' || !('Notification' in window)) return
    if (Notification.permission !== 'granted') return
    notifiedRef.current = true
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
        tag: `qa-complete-${reportId}`,
      })
      notification.onclick = () => {
        window.focus()
        notification.close()
        if (!executeError) navigate(`/qa/result/${reportId ?? jobId ?? ''}`)
      }
    } catch {
      // ignore
    }
  }, [completed, executeError, executeSummary, reportId, jobId, navigate])

  // ============ Derived data ============
  const grouped = useMemo<PageGroup[]>(() => {
    const map = new Map<string, ScenarioState[]>()
    scenarios.forEach((s) => {
      const list = map.get(s.url) ?? []
      list.push(s)
      map.set(s.url, list)
    })
    return Array.from(map, ([url, list]) => ({ url, scenarios: list }))
  }, [scenarios])

  const stats = useMemo(() => {
    let pass = 0
    let warn = 0
    let err = 0
    let executed = 0
    scenarios.forEach((s) => {
      if (s.status === 'pass') {
        pass++
        executed++
      } else if (s.status === 'warn') {
        warn++
        executed++
      } else if (s.status === 'err') {
        err++
        executed++
      }
    })
    return { pass, warn, err, executed, total: scenarios.length }
  }, [scenarios])

  const currentScenario = useMemo(
    () =>
      scenarios.find((s) => s.scenarioId === currentScenarioId) ??
      scenarios.find((s) => s.status === 'running') ??
      null,
    [scenarios, currentScenarioId],
  )
  const selectedScenario = useMemo(
    () => scenarios.find((s) => s.scenarioId === selectedScenarioId) ?? null,
    [scenarios, selectedScenarioId],
  )

  const currentStep = useMemo<StepView | null>(() => {
    if (!currentScenario) return null
    if (currentScenario.currentStepIdx == null) return currentScenario.steps[0] ?? null
    return currentScenario.steps[currentScenario.currentStepIdx] ?? null
  }, [currentScenario])

  const overallIdx = useMemo(() => {
    // 전체 스텝 중 현재까지 처리된 스텝 수
    let done = 0
    let total = 0
    scenarios.forEach((s) => {
      total += s.steps.length
      done += s.completedSteps
    })
    return { done, total }
  }, [scenarios])

  const progressPct = overallIdx.total
    ? Math.min(100, Math.round((overallIdx.done / overallIdx.total) * 100))
    : 0

  const feedListRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const el = feedListRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [logs])

  const onSelectScenario = (sid: string) => {
    userSelectedRef.current = true
    setSelectedScenarioId(sid)
  }

  // ============ Render ============
  const currentLabel = completed
    ? `완료 · ${overallIdx.total} / ${overallIdx.total}`
    : currentStep
      ? `현재 단계 · ${pad2((currentScenario?.currentStepIdx ?? 0) + 1)} / ${pad2(currentScenario?.steps.length ?? 0)}`
      : `대기 중 · 0 / ${overallIdx.total}`
  const currentName = completed
    ? '시나리오 실행 완료'
    : currentStep
      ? stepDescription(currentStep)
      : '실행을 준비하고 있어요'

  const cpStep = selectedScenario
    ? selectedScenario.currentStepIdx != null
      ? selectedScenario.steps[selectedScenario.currentStepIdx]
      : selectedScenario.steps[0]
    : null
  const cpAction = cpStep ? stepTypeLabel(cpStep.type) : 'PENDING'
  const cpDesc = cpStep
    ? stepDescription(cpStep)
    : selectedScenario
      ? `${selectedScenario.title} · 아직 진행되지 않았어요`
      : '시나리오를 선택하세요'
  const cpMeta = cpStep ? stepMeta(cpStep) : selectedScenario?.url ?? '—'

  // 영상은 URL 이 잡혔으면 상태(pass/warn/err) 관계 없이 무조건 보여준다.
  const showVideo =
    selectedScenario != null && !!selectedScenario.videoUrl
  // eslint-disable-next-line no-console
  console.log('[QA VIDEO DEBUG] render check:', {
    selectedScenarioId: selectedScenario?.scenarioId,
    selectedStatus: selectedScenario?.status,
    selectedVideoUrl: selectedScenario?.videoUrl,
    showVideo,
  })

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      <div className="qalive-wrap">
        {/* Top status bar */}
        <Card padding="none" className="qalive-status">
          <div className="qalive-status-label">{currentLabel}</div>
          <div className="qalive-status-name">{currentName}</div>
          <div className="qalive-status-progress">
            <div className="qalive-status-bar">
              <i style={{ width: `${progressPct}%` }} />
            </div>
            <div className="qalive-status-time">
              <b>{formatElapsed(elapsed)}</b> ELAPSED
            </div>
          </div>
        </Card>

        <div className="qalive-grid">
          {/* LEFT: Stats + page list */}
          <Card padding="none" className="qalive-pages">
            <div className="section-head">
              <div className="section-title">진행 페이지</div>
              <div className="section-meta">
                {stats.executed} / {stats.total}
              </div>
            </div>

            <div className="qalive-stats-inline">
              <div className="qa-stat-mini">
                <div className="k">실행됨</div>
                <div className="v">{stats.executed}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">성공</div>
                <div className="v ok">{stats.pass}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">경고</div>
                <div className="v warn">{stats.warn}</div>
              </div>
              <div className="qa-stat-mini">
                <div className="k">오류</div>
                <div className="v err">{stats.err}</div>
              </div>
            </div>

            <div className="qalive-page-list">
              {loadError && (
                <div className="line warn" style={{ padding: '12px 14px' }}>
                  ⚠ {loadError}
                </div>
              )}
              {grouped.map((group) => {
                const isExpanded = expandedUrls.has(group.url)
                const groupDone = group.scenarios.filter(
                  (s) => s.status === 'pass' || s.status === 'warn' || s.status === 'err',
                ).length
                const onToggle = () => {
                  setExpandedUrls((prev) => {
                    const next = new Set(prev)
                    if (next.has(group.url)) next.delete(group.url)
                    else next.add(group.url)
                    return next
                  })
                }
                // 그룹 상태 (모든 시나리오 합쳐서)
                const hasErr = group.scenarios.some((s) => s.status === 'err')
                const hasWarn = group.scenarios.some((s) => s.status === 'warn')
                const hasRunning = group.scenarios.some((s) => s.status === 'running')
                const allDone = group.scenarios.every(
                  (s) => s.status !== 'pending' && s.status !== 'running',
                )
                const groupStatus: ScenarioStatus = hasRunning
                  ? 'running'
                  : hasErr
                    ? 'err'
                    : hasWarn
                      ? 'warn'
                      : allDone
                        ? 'pass'
                        : 'pending'
                return (
                  <div
                    key={group.url}
                    className={['qa-page-group', isExpanded ? 'expanded' : '']
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <button
                      type="button"
                      className="qa-page-item"
                      onClick={onToggle}
                      aria-expanded={isExpanded}
                    >
                      <span className={`qa-page-status ${groupStatus}`} />
                      <div className="qa-page-info">
                        <div className="qa-page-name" title={group.url}>
                          {group.url}
                        </div>
                        <div className="qa-page-url">
                          {group.scenarios.length} SCENARIOS
                        </div>
                      </div>
                      <div className="qa-page-num">
                        {groupDone}/{group.scenarios.length}
                      </div>
                      <span className="qa-page-chev" aria-hidden>
                        ⌄
                      </span>
                    </button>
                    <div className="qa-step-list-wrap">
                      <div className="qa-step-list">
                        {group.scenarios.map((s, si) => {
                          const isActive = selectedScenarioId === s.scenarioId
                          return (
                            <button
                              key={s.scenarioId}
                              type="button"
                              className="qa-step-row"
                              onClick={() => onSelectScenario(s.scenarioId)}
                              style={{
                                background: isActive
                                  ? 'rgba(140,205,255,0.08)'
                                  : undefined,
                                border: 'none',
                                width: '100%',
                                textAlign: 'left',
                                cursor: 'pointer',
                              }}
                            >
                              <span className={`qa-step-status ${s.status}`} />
                              <div className="qa-step-num">{pad2(si + 1)}</div>
                              <div className="qa-step-info">
                                <div className="qa-step-action">
                                  {stepTypeLabel(s.steps[0]?.type ?? 'goto')}
                                  {s.durationMs != null && (
                                    <span style={{ marginLeft: 6, opacity: 0.55 }}>
                                      · {elapsedShort(s.durationMs)}
                                    </span>
                                  )}
                                </div>
                                <div className="qa-step-desc">{s.title}</div>
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </Card>

          {/* CENTER: Current work / video panel */}
          <Card padding="none" className="qalive-current-panel">
            <div className="section-head">
              <div className="section-title">
                {showVideo ? '시나리오 영상' : '페이지 분석'}
              </div>
              <div className="section-meta">
                {showVideo
                  ? selectedScenario?.status === 'pass'
                    ? '✓ 완료'
                    : selectedScenario?.status === 'warn'
                      ? '⚠ 경고'
                      : '✗ 실패'
                  : '실시간'}
              </div>
            </div>
            <div className="qalive-cp-action">{cpAction}</div>
            <div className="qalive-cp-desc">{cpDesc}</div>
            <div className="qalive-cp-meta">{cpMeta}</div>

            <div className="qalive-cp-frame">
              <div className="qalive-cp-overlay-tl">뷰포트 1920×1080</div>
              <div className="qalive-cp-overlay-br">
                {selectedScenario
                  ? `${selectedScenario.steps.length} steps`
                  : '—'}
              </div>
              {showVideo && selectedScenario?.videoUrl ? (
                <div className="qalive-cp-frame-inner">
                  <video
                    src={selectedScenario.videoUrl}
                    controls
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  >
                    영상을 재생할 수 없습니다.
                  </video>
                </div>
              ) : (
                <>
                  {cpStep && (
                    <div
                      className="qalive-cp-pulse"
                      style={{ left: '55%', top: '42%' }}
                    />
                  )}
                  <div className="qalive-cp-frame-inner">
                    <div className="qalive-cp-skeleton">
                      <div className="qa-sk qa-sk-bar" style={{ width: '18%' }} />
                      <div className="qa-sk qa-sk-bar qa-sk-input" />
                      <div className="qa-sk-row">
                        <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                        <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                        <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                        <div className="qa-sk qa-sk-block" style={{ height: 56 }} />
                      </div>
                      <div className="qa-sk qa-sk-bar" style={{ width: '42%' }} />
                      <div
                        className="qa-sk qa-sk-bar"
                        style={{ width: '78%', opacity: 0.4 }}
                      />
                      <div
                        className="qa-sk qa-sk-bar"
                        style={{ width: '55%', opacity: 0.4 }}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          </Card>

          {/* RIGHT: Live log feed */}
          <div className="qalive-right">
            <Card padding="none" className="qalive-feed">
              <div className="section-head">
                <div className="section-title">실행 로그</div>
                <div className="live-pill">
                  <span className="live-dot" />
                  <span>{completed ? 'DONE' : 'LIVE'}</span>
                </div>
              </div>
              <div className="qalive-feed-list" ref={feedListRef}>
                {logs.length === 0 ? (
                  <div className="line empty">
                    아직 이벤트가 없어요. 실행이 시작되면 여기에 표시됩니다.
                  </div>
                ) : (
                  logs.map((l, i) => (
                    <div
                      key={`${l.time}-${i}`}
                      className={['line', l.cls, i === logs.length - 1 ? 'new' : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      [{l.time}] {l.text}
                    </div>
                  ))
                )}
              </div>
              {executeError && (
                <div
                  style={{
                    marginTop: 8,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'rgba(255, 134, 153, 0.08)',
                    boxShadow: 'inset 0 0 0 1px rgba(255, 134, 153, 0.25)',
                    fontSize: 12,
                    color: 'var(--err)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  ⚠ {executeError}
                </div>
              )}
              <Button
                type="button"
                fullWidth
                disabled={!completed || !!executeError}
                className="qalive-done"
                onClick={() => navigate(`/qa/result/${reportId ?? jobId ?? ''}`)}
              >
                {executeSummary
                  ? `완료 → (${executeSummary.passed}/${executeSummary.totalScenarios})`
                  : '완료 →'}
              </Button>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
