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
  toDisplayScenarioText,
  type PipelineStateResponse,
  type ScenarioItem,
  type StepView,
  type StepViewType,
} from '@/api/qaApi'
import { showDesktopNotification } from '@/lib/desktopNotification'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

type ScenarioStatus = 'pending' | 'running' | 'pass' | 'warn' | 'err'

interface ScenarioState {
  scenarioId: string
  title: string
  // GMS 가 생성한 자연어 시나리오 요약 — 시나리오 헤더 부제로 표시.
  // null/빈 경우는 백엔드가 아직 안 만들어준 케이스(예: descriptionsReady=false).
  summary: string | null
  // 각 step 의 자연어 설명. stepDescriptions[i] 가 있으면 룰 기반 stepDescription
  // 대신 이걸 노출 — 사용자에게 더 친절한 문장.
  stepDescriptions: string[] | null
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

interface PersistedProgressState {
  scenarios?: ScenarioState[]
  logs?: LogEntry[]
  executeError?: string | null
  executeSummary?: QaExecuteDoneData | null
  completed?: boolean
  elapsed?: number
  expandedUrls?: string[]
  selectedScenarioId?: string | null
  currentScenarioId?: string | null
  startedAtMs?: number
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
const QA_LABEL_MAX_LENGTH = 35

function truncateQaLabel(value: string, maxLength = QA_LABEL_MAX_LENGTH): string {
  const chars = Array.from(value)
  return chars.length > maxLength ? `${chars.slice(0, maxLength).join('')}...` : value
}

function elapsedShort(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60).slice(0, 2)}.00`
}

function scenarioUrl(s: { steps: StepView[] }): string {
  const firstGoto = s.steps.find((step) => step.type === 'goto' && !!step.url)
  return firstGoto?.url ?? '—'
}

function createScenarioState(s: ScenarioItem): ScenarioState {
  return {
    scenarioId: s.scenarioId,
    title: toDisplayScenarioText(s.title),
    summary: s.summary == null ? null : toDisplayScenarioText(s.summary),
    stepDescriptions: Array.isArray(s.stepDescriptions) ? s.stepDescriptions : null,
    url: scenarioUrl(s),
    steps: s.steps,
    status: 'pending',
    completedSteps: 0,
    currentStepIdx: null,
    durationMs: null,
    videoUrl: null,
  }
}

function sanitizeScenarioState(s: ScenarioState): ScenarioState {
  return {
    ...s,
    title: toDisplayScenarioText(s.title),
    summary: s.summary == null ? null : toDisplayScenarioText(s.summary),
  }
}

function mergeScenarioState(
  incoming: ScenarioState[],
  saved: ScenarioState[],
): ScenarioState[] {
  if (!saved.length) return incoming
  const savedById = new Map(saved.map((s) => [s.scenarioId, s]))
  const merged = incoming.map((s) => {
    const prev = savedById.get(s.scenarioId)
    if (!prev) return s
    return {
      ...s,
      status: prev.status,
      completedSteps: Math.min(prev.completedSteps, s.steps.length),
      currentStepIdx: prev.currentStepIdx,
      durationMs: prev.durationMs,
      videoUrl: prev.videoUrl,
    }
  })
  const incomingIds = new Set(incoming.map((s) => s.scenarioId))
  saved.forEach((s) => {
    if (!incomingIds.has(s.scenarioId)) merged.push(s)
  })
  return merged
}

function stepRuntimeStatus(s: ScenarioState, index: number): ScenarioStatus {
  if (s.currentStepIdx === index && s.status === 'running') return 'running'
  if (index < s.completedSteps) {
    if (s.status === 'err' && index === Math.max(0, s.completedSteps - 1)) return 'err'
    if (s.status === 'warn' && index === Math.max(0, s.completedSteps - 1)) return 'warn'
    return 'pass'
  }
  if (s.status === 'err' && s.currentStepIdx == null && index === s.completedSteps) {
    return 'err'
  }
  return 'pending'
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

function isTerminalScenarioStatus(status: ScenarioStatus): boolean {
  return status === 'pass' || status === 'warn' || status === 'err'
}

function resolveScenarioStatus(
  current: ScenarioStatus,
  incoming: ScenarioStatus | null,
): ScenarioStatus {
  if (!incoming) return current
  if (isTerminalScenarioStatus(current) && !isTerminalScenarioStatus(incoming)) {
    return current
  }
  return incoming
}

// 객체를 재귀적으로 훑어서 영상 URL 같이 생긴 문자열을 찾는다.
// (백엔드가 어떤 키로 내려주는지 확정 안 됐기 때문에 brute-force 탐색)
type RuntimeScenarioLike = {
  scenarioId?: unknown
  scenario_id?: unknown
  id?: unknown
  scenarioName?: unknown
  scenario_name?: unknown
  name?: unknown
  title?: unknown
  scenarioIndex?: unknown
  scenario_index?: unknown
  index?: unknown
  status?: unknown
  durationMs?: unknown
  duration_ms?: unknown
  videoUrl?: unknown
  scenarioVideoUrl?: unknown
  videoArtifact?: { presignedUrl?: unknown; url?: unknown }
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function compactKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function runtimeScenarioId(sc: RuntimeScenarioLike | undefined): string | null {
  const raw = sc?.scenarioId ?? sc?.scenario_id ?? sc?.id
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return stringValue(raw)
}

function runtimeScenarioNames(sc: RuntimeScenarioLike | undefined): string[] {
  return [
    stringValue(sc?.scenarioName),
    stringValue(sc?.scenario_name),
    stringValue(sc?.name),
    stringValue(sc?.title),
  ]
    .filter((v): v is string => !!v)
    .flatMap((v) => [v, toDisplayScenarioText(v)])
}

function runtimeScenarioIndex(sc: RuntimeScenarioLike | undefined): number | null {
  return numberValue(sc?.scenarioIndex ?? sc?.scenario_index ?? sc?.index)
}

function findRuntimeScenario(
  scenarios: ScenarioState[],
  sc: RuntimeScenarioLike | undefined,
): ScenarioState | undefined {
  if (!sc) return undefined
  const sid = runtimeScenarioId(sc)
  if (sid) {
    return scenarios.find((scenario) => scenario.scenarioId === sid)
  }

  const names = runtimeScenarioNames(sc).map(compactKey)
  if (names.length) {
    const titleMatch = scenarios.find((scenario) =>
      names.includes(compactKey(scenario.title)),
    )
    if (titleMatch) return titleMatch
  }

  const eventIndex = runtimeScenarioIndex(sc)
  if (eventIndex != null && eventIndex >= 0) {
    return scenarios[eventIndex]
  }

  return undefined
}

function completeUnfinishedScenarios(scenarios: ScenarioState[]): ScenarioState[] {
  return scenarios.map((scenario) =>
    isTerminalScenarioStatus(scenario.status)
      ? scenario
      : {
          ...scenario,
          status: 'pass',
          completedSteps: scenario.steps.length,
          currentStepIdx: null,
        },
  )
}

function findVideoUrlDeep(
  obj: unknown,
  path: string[] = [],
  depth = 0,
): { url: string; path: string } | null {
  if (depth > 6) return null
  if (obj == null) return null
  if (typeof obj === 'string') {
    const joinedPath = path.join('.').toLowerCase()
    const isPlayableUrl = /^(https?:\/\/|blob:|data:video\/)/i.test(obj)
    const keySuggestsVideo =
      /(video|recording|screenrecord|screen_record|recorded)/i.test(joinedPath)
    const looksLikeVideo =
      (isPlayableUrl && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(obj)) ||
      (isPlayableUrl && keySuggestsVideo) ||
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
  const artifacts = event.artifacts as
    | {
        video?: unknown
        videoArtifact?: { presignedUrl?: unknown; url?: unknown }
        scenarioVideoArtifact?: { presignedUrl?: unknown; url?: unknown }
      }
    | undefined
  const videoObject = artifacts?.video as
    | { presignedUrl?: unknown; url?: unknown }
    | undefined
  const scenario = event.scenario as
    | {
        videoUrl?: unknown
        scenarioVideoUrl?: unknown
        videoArtifact?: { presignedUrl?: unknown; url?: unknown }
      }
    | undefined
  // 알려진 후보 키들
  const candidates: Array<[string, unknown]> = [
    ['artifacts.videoUrl', event.artifacts?.videoUrl],
    ['artifacts.video.presignedUrl', videoObject?.presignedUrl],
    ['artifacts.video.url', videoObject?.url],
    ['artifacts.videoArtifact.presignedUrl', artifacts?.videoArtifact?.presignedUrl],
    ['artifacts.videoArtifact.url', artifacts?.videoArtifact?.url],
    [
      'artifacts.scenarioVideoArtifact.presignedUrl',
      artifacts?.scenarioVideoArtifact?.presignedUrl,
    ],
    ['artifacts.scenarioVideoUrl', event.artifacts?.scenarioVideoUrl],
    ['artifacts.presignedVideoUrl', event.artifacts?.presignedVideoUrl],
    ['artifacts.videoPresignedUrl', event.artifacts?.videoPresignedUrl],
    ['artifacts.recordingUrl', event.artifacts?.recordingUrl],
    ['artifacts.video', artifacts?.video],
    ['scenario.videoUrl', scenario?.videoUrl],
    ['scenario.videoArtifact.presignedUrl', scenario?.videoArtifact?.presignedUrl],
    ['scenario.videoArtifact.url', scenario?.videoArtifact?.url],
    ['scenario.scenarioVideoUrl', scenario?.scenarioVideoUrl],
  ]
  for (const [key, v] of candidates) {
    if (
      typeof v === 'string' &&
      /^(https?:\/\/|blob:|data:video\/)/i.test(v)
    ) {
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
  const [selectedStepOverride, setSelectedStepOverride] = useState<{
    scenarioId: string
    index: number
  } | null>(null)
  const [currentScenarioId, setCurrentScenarioId] = useState<string | null>(null)
  const [maxExecutedCount, setMaxExecutedCount] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)

  const startedAtRef = useRef<number>(Date.now())
  const elapsedRef = useRef(0)
  const userSelectedRef = useRef(false)
  const notifiedRef = useRef(false)
  const skipProgressPersistRef = useRef(true)
  const autoExpandedUrlsRef = useRef<Set<string>>(new Set())
  // 최신 scenarios 를 setState updater 밖에서 읽기 위한 미러
  const scenariosRef = useRef<ScenarioState[]>([])
  useEffect(() => {
    scenariosRef.current = scenarios
  }, [scenarios])
  useEffect(() => {
    elapsedRef.current = elapsed
  }, [elapsed])
  // 동일 reportId 에서 video 백필을 1회만 수행하도록 가드 (재시도 시 release).
  const videoBackfillInFlightRef = useRef(false)
  // backfill 재시도 setTimeout 들 — unmount / reportId 변경 시 일괄 clear.
  const backfillTimersRef = useRef<number[]>([])
  useEffect(() => {
    return () => {
      backfillTimersRef.current.forEach((id) => window.clearTimeout(id))
      backfillTimersRef.current = []
    }
  }, [reportId])

  useEffect(() => {
    if (!reportId || typeof window === 'undefined') return
    skipProgressPersistRef.current = true
    try {
      const raw = sessionStorage.getItem(`autoqa.progress.${reportId}`)
      if (!raw) return
      const saved = JSON.parse(raw) as PersistedProgressState
      if (typeof saved.startedAtMs === 'number') {
        startedAtRef.current = saved.startedAtMs
      }
      if (Array.isArray(saved.scenarios) && saved.scenarios.length) {
        const sanitized = saved.scenarios.map(sanitizeScenarioState)
        setScenarios(sanitized)
        scenariosRef.current = sanitized
      }
      if (Array.isArray(saved.logs)) setLogs(saved.logs.slice(-120))
      if (typeof saved.completed === 'boolean') {
        setCompleted(saved.completed)
        if (saved.completed) notifiedRef.current = true
      }
      if (typeof saved.elapsed === 'number') setElapsed(saved.elapsed)
      setExecuteError(saved.executeError ?? null)
      setExecuteSummary(saved.executeSummary ?? null)
      setSelectedScenarioId(saved.selectedScenarioId ?? null)
      setCurrentScenarioId(saved.currentScenarioId ?? null)
      if (Array.isArray(saved.expandedUrls)) {
        setExpandedUrls(new Set(saved.expandedUrls))
      }
    } catch {
      // ignore corrupt cache
    }
  }, [reportId])

  useEffect(() => {
    if (!reportId || typeof window === 'undefined') return
    if (skipProgressPersistRef.current) {
      skipProgressPersistRef.current = false
      return
    }
    try {
      sessionStorage.setItem(
        `autoqa.progress.${reportId}`,
        JSON.stringify({
          scenarios,
          logs: logs.slice(-120),
          executeError,
          executeSummary,
          completed,
          elapsed,
          expandedUrls: Array.from(expandedUrls),
          selectedScenarioId,
          currentScenarioId,
          startedAtMs: startedAtRef.current,
        } satisfies PersistedProgressState),
      )
    } catch {
      // ignore quota
    }
  }, [
    reportId,
    scenarios,
    logs,
    executeError,
    executeSummary,
    completed,
    elapsed,
    expandedUrls,
    selectedScenarioId,
    currentScenarioId,
  ])

  // 시나리오 종료 시점마다 호출되어 DB persist 된 시나리오들의 video URL 을 끌어와
  // 화면 state 에 머지한다. 호출 빈도 제어는 scheduleBackfill 의 디바운스로 처리.
  //
  // 왜 per-scenario REST 가 아니라 일괄인가:
  //   1) realtime WS 의 scenarioId 는 Redis 문자열 ID ('search_flow_001' 등).
  //   2) backend `/scenarios/:id` 는 숫자 DB ID 만 받음 → 문자열 ID 호출은 500.
  //   3) `/reports/:id/pages` + `/pages/:id/scenarios` 흐름으로 DB 시나리오를
  //      읽어 scenarioName 매칭으로 frontend state 의 title 과 연결.
  const backfillVideoUrls = async (): Promise<boolean> => {
    if (!reportId) return false
    if (videoBackfillInFlightRef.current) return false
    videoBackfillInFlightRef.current = true
    try {
      const reportPages = await qaApi.getReportPages(reportId)
      const perPage = await Promise.all(
        reportPages.pages.map((p) =>
          qaApi
            .getPageScenarios(p.pageId)
            .then((r) => r.scenarios)
            .catch(() => []),
        ),
      )
      const allDbScenarios = perPage.flat()
      // scenarioName → videoUrl 매핑 (DB persist 된 시나리오만)
      const videoByName = new Map<string, string>()
      allDbScenarios.forEach((s) => {
        if (s.scenarioName && s.scenarioVideoUrl) {
          videoByName.set(compactKey(s.scenarioName), s.scenarioVideoUrl)
        }
      })
      if (videoByName.size === 0) return false
      let merged = false
      let firstMergedScenarioId: string | null = null
      setScenarios((prev) =>
        prev.map((s) => {
          if (s.videoUrl) return s
          const hit = videoByName.get(compactKey(s.title))
          if (!hit) return s
          merged = true
          firstMergedScenarioId ??= s.scenarioId
          return { ...s, videoUrl: hit }
        }),
      )
      if (firstMergedScenarioId && !userSelectedRef.current) {
        setSelectedScenarioId(firstMergedScenarioId)
      }
      return merged
    } catch {
      // best-effort video backfill
      return false
    } finally {
      // 한 번 성공해도 다음 시나리오 종료 때 또 호출돼야 하니 항상 해제.
      videoBackfillInFlightRef.current = false
    }
  }

  // 짧은 시간 안에 여러 시나리오가 동시에 끝나도 backfill 은 한 번만.
  // 백엔드 persist 가 비동기라 종료 이벤트와 DB 반영 사이 약간의 시차를 위해 800ms.
  const pendingBackfillTimerRef = useRef<number | null>(null)
  const scheduleBackfill = (delay = 800, attempt = 0) => {
    if (pendingBackfillTimerRef.current != null) return
    const tid = window.setTimeout(() => {
      pendingBackfillTimerRef.current = null
      void backfillVideoUrls().then(() => {
        const hasFinishedMissingVideo = scenariosRef.current.some(
          (s) =>
            (s.status === 'pass' || s.status === 'warn' || s.status === 'err') &&
            !s.videoUrl,
        )
        if (hasFinishedMissingVideo && attempt < 4) {
          scheduleBackfill(Math.min(6000, Math.round(delay * 1.7)), attempt + 1)
        }
      })
    }, delay)
    pendingBackfillTimerRef.current = tid
    backfillTimersRef.current.push(tid)
  }

  // ============ 새로고침 대응 — Redis 스냅샷으로 현재 단계 복구 (스펙 §14) ============
  // 동시에 주기 폴링 안전망. WS 가 QA_EXECUTE_DONE/FAILED 를 누락하는 경우
  // (네트워크 이슈 / publisher 일시 지연 등) 에도 완료 상태를 잡아낼 수 있도록.
  // completed 가 true 가 되거나 cancel 되면 즉시 중지.
  useEffect(() => {
    if (!reportId) return
    let cancelled = false
    let stopped = false

    const apply = (data: PipelineStateResponse) => {
      const createdMs = Date.parse(data.created_at)
      if (Number.isFinite(createdMs)) startedAtRef.current = createdMs
      if (data.status === 'COMPLETED') {
        setExecuteError(null)
        setCompleted(true)
        setScenarios(completeUnfinishedScenarios)
        scheduleBackfill()
        stopped = true
      } else if (data.status === 'FAILED' || data.status === 'CANCELLED') {
        setExecuteError(data.failure_reason ?? 'QA 실행이 중단되었습니다.')
        setCompleted(true)
        stopped = true
      }
    }

    const fetchOnce = () => {
      qaApi
        .getPipelineState(reportId)
        .then((data) => {
          if (cancelled || !data) return
          apply(data)
        })
        .catch(() => {
          // 스냅샷 없으면 WS 이벤트만으로 진행
        })
    }

    fetchOnce()
    const pollId = window.setInterval(() => {
      if (stopped) return
      fetchOnce()
    }, 6000)

    const onVisibility = () => {
      if (document.visibilityState !== 'visible' || stopped) return
      fetchOnce()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      window.clearInterval(pollId)
      document.removeEventListener('visibilitychange', onVisibility)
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
        const initial = data.scenarios.map((s: ScenarioItem) => createScenarioState(s))
        setScenarios((prev) => mergeScenarioState(initial, prev))
        const firstUrl = initial[0]?.url
        if (firstUrl) {
          setExpandedUrls((current) => (current.size ? current : new Set([firstUrl])))
        }
        setSelectedScenarioId((current) => current ?? initial[0]?.scenarioId ?? null)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        // 이미 sessionStorage 에서 시나리오를 복원했으면 preview 실패는 무시.
        // 완료된 QA 로 재진입할 때 Redis TTL 이 만료돼 404("Scenarios not found
        // in Redis: reportId=...") 가 정상적으로 떨어지므로 노출할 필요가 없다.
        if (scenariosRef.current.length > 0) return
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
      const nowElapsed = elapsedRef.current
      setLogs((prev) => [
        ...prev,
        {
          time: `${pad2(Math.floor(nowElapsed / 60))}:${pad2(nowElapsed % 60)}`,
          text,
          cls,
        },
      ])
    }

    const handleExecute = (event: QaWsEvent) => {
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
          setScenarios(completeUnfinishedScenarios)
          // backend 의 QaScenarioResultConsumer 가 DB persist + video URL 업데이트를
          // 비동기로 수행하기 때문에 즉시 호출하면 빈 응답이 올 수 있다. 약간 지연 후
          // 백필, 빈 응답이면 한 번 더 재시도.
          const tryBackfill = (delay: number, attempt: number) => {
            const tid = window.setTimeout(() => {
              void backfillVideoUrls().then(() => {
                const hasFinishedMissingVideo = scenariosRef.current.some(
                  (s) =>
                    (s.status === 'pass' || s.status === 'warn' || s.status === 'err') &&
                    !s.videoUrl,
                )
                if (hasFinishedMissingVideo && attempt < 3) {
                  tryBackfill(delay * 2, attempt + 1)
                }
              })
            }, delay)
            backfillTimersRef.current.push(tid)
          }
          tryBackfill(800, 0)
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

      const sc = event.scenario as RuntimeScenarioLike | undefined
      const step = event.step

      // 시나리오 상태 갱신
      if (sc) {
        const target = findRuntimeScenario(scenariosRef.current, sc)
        const sid = target?.scenarioId ?? runtimeScenarioId(sc)
        const nextStatus = mapStatus(stringValue(sc.status) ?? event.status)
        const videoHit = extractVideoUrl(event)
        if (
          !videoHit &&
          (nextStatus === 'pass' ||
            nextStatus === 'warn' ||
            nextStatus === 'err')
        ) {
          // 시나리오가 끝나는 이벤트인데 video URL 이 없음 — 페이로드 덤프 후 backfill 트리거.
          // 백엔드의 QaScenarioResultConsumer 가 DB persist 를 비동기로 처리해
          // 종료 이벤트 시점엔 DB에 아직 없을 수 있으니 디바운스 대기 후 일괄 fetch.
          scheduleBackfill()
        }
        setScenarios((prev) => {
          if (!target) return prev
          const next = prev.map((s) => {
            if (s.scenarioId !== target.scenarioId) return s
            const status = resolveScenarioStatus(s.status, nextStatus)
            const isDone = isTerminalScenarioStatus(status)
            return {
              ...s,
              status,
              durationMs: numberValue(sc.durationMs ?? sc.duration_ms) ?? s.durationMs,
              videoUrl: videoHit?.url ?? s.videoUrl,
              // 시나리오가 종료되면 모든 step 완료로 표시
              completedSteps: isDone ? s.steps.length : s.completedSteps,
              currentStepIdx: isDone ? null : s.currentStepIdx,
            }
          })
          return next
        })

        if (sid && nextStatus === 'running') {
          setCurrentScenarioId(sid)
          if (!userSelectedRef.current) setSelectedScenarioId(sid)
          // 시나리오 그룹 펼치기
          if (target) setExpandedUrls((urls) => new Set([...urls, target.url]))
        }

        if (sid && videoHit && !userSelectedRef.current) {
          setSelectedScenarioId(sid)
        }

        // per-scenario REST 호출은 안 한다 — backend `/scenarios/:id` 는 숫자 DB ID
        // 만 받는데 WS scenarioId 는 Redis 문자열이라 500. 대신 종료 시점에
        // scheduleBackfill() 로 일괄 backfill 을 디바운스 트리거 (위 분기 참고).
      }

      // 스텝 상태 갱신
      if (step && sc) {
        const target = findRuntimeScenario(scenariosRef.current, sc)
        if (target) {
          const stepStatus = (step.status ?? '').toUpperCase()
          const rawIdx = numberValue(step.stepIndex)
          if (rawIdx == null) return
          const idx = Math.max(0, rawIdx)
          setScenarios((prev) =>
            prev.map((s) => {
              if (s.scenarioId !== target.scenarioId) return s
              if (stepStatus === 'RUNNING') {
                if (isTerminalScenarioStatus(s.status)) return s
                const latestIdx = Math.max(s.currentStepIdx ?? -1, s.completedSteps - 1)
                if (idx <= latestIdx) return s
                return { ...s, status: 'running', currentStepIdx: idx }
              }
              if (
                stepStatus === 'PASSED' ||
                stepStatus === 'FAILED' ||
                stepStatus === 'SKIPPED' ||
                stepStatus === 'PARTIAL'
              ) {
                const nextCompleted = Math.min(s.steps.length, idx + 1)
                return {
                  ...s,
                  completedSteps: Math.max(s.completedSteps, nextCompleted),
                }
              }
              return s
            }),
          )
        }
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
      const text = entry.message?.trim() ? entry.message : entry.raw
      if (!text) return
      setLogs((prev) => [
        ...prev,
        {
          time: `${pad2(Math.floor(elapsedRef.current / 60))}:${pad2(
            elapsedRef.current % 60,
          )}`,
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
    if (executeError) return
    if (reportId) {
      sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
      sessionStorage.removeItem(`autoqa.graph.${reportId}`)
    }
  }, [completed, executeError, reportId])

  // ============ Desktop notification ============
  useEffect(() => {
    if (!completed) return
    if (notifiedRef.current) return
    notifiedRef.current = true
    const title = executeError ? 'QA 실행 실패' : 'QA 실행 완료'
    const body = executeError
      ? executeError
      : executeSummary
        ? `성공 ${executeSummary.passed} · 경고 ${executeSummary.partial} · 실패 ${executeSummary.failed} (총 ${executeSummary.totalScenarios})`
        : '결과 페이지에서 확인하세요.'
    void showDesktopNotification({
      title,
      body,
      tag: `qa-complete-${reportId}`,
      onClick: () => {
        if (!executeError) navigate(`/qa/progress/${reportId ?? jobId ?? ''}`)
      },
    })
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

  useEffect(() => {
    const newUrls = grouped
      .map((group) => group.url)
      .filter((url) => !autoExpandedUrlsRef.current.has(url))
    if (!newUrls.length) return

    newUrls.forEach((url) => autoExpandedUrlsRef.current.add(url))
    setExpandedUrls((current) => {
      const next = new Set(current)
      newUrls.forEach((url) => next.add(url))
      return next
    })
  }, [grouped])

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

  useEffect(() => {
    autoExpandedUrlsRef.current = new Set()
    setMaxExecutedCount(0)
  }, [reportId])

  useEffect(() => {
    setMaxExecutedCount((current) => Math.max(current, stats.executed))
  }, [stats.executed])

  const visibleExecutedCount = Math.min(maxExecutedCount, stats.total)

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
    setSelectedStepOverride(null)
  }

  const goResult = () => {
    const id = reportId ?? jobId ?? ''
    if (typeof window !== 'undefined' && id) {
      sessionStorage.removeItem(REPORT_ID_KEY)
      sessionStorage.removeItem(`autoqa.analysis.${id}`)
      sessionStorage.removeItem(`autoqa.graph.${id}`)
    }
    navigate(`/qa/result/${id}`)
  }

  // ============ Render ============
  const currentLabel = completed
    ? `완료 · ${overallIdx.total} / ${overallIdx.total}`
    : currentStep
      ? `현재 단계 · ${pad2((currentScenario?.currentStepIdx ?? 0) + 1)} / ${pad2(currentScenario?.steps.length ?? 0)}`
      : `대기 중 · 0 / ${overallIdx.total}`
  // 현재 step 의 자연어 설명도 GMS stepDescriptions 우선, 없으면 룰 폴백.
  const currentStepAiDesc =
    currentScenario && currentScenario.currentStepIdx != null
      ? currentScenario.stepDescriptions?.[currentScenario.currentStepIdx] ?? null
      : null
  const currentNameRaw = completed
    ? '시나리오 실행 완료'
    : currentStep
      ? currentStepAiDesc || stepDescription(currentStep)
      : '실행을 준비하고 있어요'
  const currentName = truncateQaLabel(currentNameRaw)

  const selectedStepIndex = selectedScenario
    ? selectedStepOverride?.scenarioId === selectedScenario.scenarioId
      ? selectedStepOverride.index
      : selectedScenario.currentStepIdx ??
      Math.min(selectedScenario.completedSteps, Math.max(0, selectedScenario.steps.length - 1))
    : null
  const selectedStep =
    selectedScenario && selectedStepIndex != null
      ? selectedScenario.steps[selectedStepIndex] ?? null
      : null
  const cpMeta = selectedScenario?.url ?? '—'
  const selectedScenarioLabel = selectedScenario
    ? selectedScenario.summary || selectedScenario.title
    : null

  // 영상은 URL 이 잡혔으면 상태(pass/warn/err) 관계 없이 무조건 보여준다.
  const showVideo =
    selectedScenario != null && !!selectedScenario.videoUrl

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
          </div>
        </Card>

        <div className="qalive-grid">
          {/* LEFT: Stats + page list */}
          <Card padding="none" className="qalive-pages">
            <div className="section-head">
              <div className="section-title">진행 페이지</div>
              <div className="section-meta">
                {visibleExecutedCount} / {stats.total}
              </div>
            </div>

            <div className="qalive-stats-inline">
              <div className="qa-stat-mini">
                <div className="k">실행됨</div>
                <div className="v">{visibleExecutedCount}</div>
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
                                <div className="qa-step-desc" title={s.title}>
                                  {truncateQaLabel(s.title)}
                                </div>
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

          {/* CENTER: Scenario step list */}
          <Card padding="none" className="qalive-current-panel">
            <div className="section-head">
              <div className="section-title">시나리오 단계</div>
              <div className="section-meta">
                {selectedScenario
                  ? `${selectedScenario.completedSteps}/${selectedScenario.steps.length}`
                  : '대기'}
              </div>
            </div>
            {!selectedScenario ? (
              <div className="qalive-empty">
                <div className="qalive-empty-title">시나리오를 선택하세요</div>
                <div className="qalive-empty-sub">
                  왼쪽 목록에서 실행 중인 시나리오를 고르면 단계가 표시됩니다.
                </div>
              </div>
            ) : (
              <>
                <div className="qalive-scenario-head">
                  <span className={`qa-page-status ${selectedScenario.status}`} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {/* GMS 자연어 요약을 우선 표시 — 리포트 페이지 시나리오 상세
                        헤더가 scenarioName(=한국어 설명) 을 쓰는 것과 톤 통일.
                        summary 가 없으면(가공 전) AI 가 박은 raw title 폴백. */}
                    <div className="qalive-scenario-title" title={selectedScenarioLabel ?? undefined}>
                      {selectedScenarioLabel ? truncateQaLabel(selectedScenarioLabel) : ''}
                    </div>
                    <div className="qalive-scenario-meta">{cpMeta}</div>
                  </div>
                </div>
                <div className="qalive-step-detail-list">
                  {selectedScenario.steps.map((step, index) => {
                    const runtimeStatus = stepRuntimeStatus(selectedScenario, index)
                    const active = index === selectedStepIndex
                    // GMS 자연어 설명이 있으면 우선. 없으면 step.type 기반 룰 폴백.
                    const aiDesc =
                      selectedScenario.stepDescriptions?.[index] ?? null
                    return (
                      <div
                        key={`${selectedScenario.scenarioId}-${index}`}
                        role="button"
                        tabIndex={0}
                        className={[
                          'qalive-step-detail',
                          runtimeStatus,
                          active ? 'active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() =>
                          setSelectedStepOverride({
                            scenarioId: selectedScenario.scenarioId,
                            index,
                          })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            setSelectedStepOverride({
                              scenarioId: selectedScenario.scenarioId,
                              index,
                            })
                          }
                        }}
                      >
                        <div className="qalive-step-detail-top">
                          <span className={`qa-step-status ${runtimeStatus}`} />
                          <span className="qalive-step-index">{pad2(index + 1)}</span>
                          <span className="qalive-step-type">
                            {stepTypeLabel(step.type)}
                          </span>
                        </div>
                        <div className="qalive-step-name">
                          {aiDesc || stepDescription(step)}
                        </div>
                        <div className="qalive-step-meta">{stepMeta(step)}</div>
                      </div>
                    )
                  })}
                </div>
              </>
            )}
          </Card>

          {/* RIGHT: Video panel */}
          <Card padding="none" className="qalive-run-panel">
            <div className="section-head">
              <div className="section-title">실행 영상</div>
              <div className="section-meta">
                {showVideo
                  ? selectedScenario?.status === 'pass'
                    ? '완료'
                    : selectedScenario?.status === 'warn'
                      ? '경고'
                      : selectedScenario?.status === 'err'
                        ? '실패'
                        : '실행 중'
                  : '대기'}
              </div>
            </div>
            <div className="qalive-cp-frame">
              <div className="qalive-cp-overlay-tl">
                {selectedScenario?.title ?? '시나리오 대기'}
              </div>
              <div className="qalive-cp-overlay-br">
                {selectedStep ? stepTypeLabel(selectedStep.type) : '—'}
              </div>
              {showVideo && selectedScenario?.videoUrl ? (
                <div className="qalive-cp-frame-inner video">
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
                  {selectedStep && (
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
            {selectedStep && (
              <div
                style={{
                  marginTop: 12,
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'rgba(140, 205, 255, 0.08)',
                  boxShadow: 'inset 0 0 0 1px rgba(140, 205, 255, 0.22)',
                }}
              >
                <div
                  style={{
                    fontSize: 11,
                    fontWeight: 900,
                    letterSpacing: 0,
                    color: 'rgba(190, 225, 255, 0.72)',
                    textTransform: 'uppercase',
                  }}
                >
                  {pad2((selectedStepIndex ?? 0) + 1)} · {stepTypeLabel(selectedStep.type)}
                </div>
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 14,
                    fontWeight: 800,
                    color: 'rgba(244, 248, 255, 0.95)',
                    lineHeight: 1.45,
                  }}
                >
                  {selectedScenario?.stepDescriptions?.[selectedStepIndex ?? -1] ??
                    stepDescription(selectedStep)}
                </div>
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 12,
                    color: 'rgba(210, 228, 255, 0.66)',
                    lineHeight: 1.45,
                    wordBreak: 'break-word',
                  }}
                >
                  {stepMeta(selectedStep)}
                </div>
              </div>
            )}
            {executeError && (
              <div
                style={{
                  margin: '12px 16px 0',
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
            <div style={{ padding: '12px 16px 16px' }}>
              <Button
                type="button"
                fullWidth
                disabled={!completed || !!executeError}
                className="qalive-done"
                onClick={goResult}
              >
                완료
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  )
}
