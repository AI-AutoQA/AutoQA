import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import * as THREE from 'three'
import Button from '@/components/common/Button'
import ImageLightbox from '@/components/common/ImageLightbox'
import {
  qaApi,
  type PipelineStateResponse,
  type QaPage,
  type QaPageGraphEdge,
  type QaPageGraphNode,
  type QaReportDetail,
} from '@/api/qaApi'
import {
  connectQaSocket,
  REPORT_ID_KEY,
  type QaLogEntry,
  type PipelineDetailStageData,
  type PlaywrightRealtimeEvent,
  type QaWsEvent,
} from '@/api/qaWs'
import { showDesktopNotification } from '@/lib/desktopNotification'

interface PageType {
  name: string
  type: string
  status: string
  url: string
  isError?: boolean
  screenshotUrl?: string | null
}

const DEPTH_COLORS = [
  { hex: 0xffffff, css: '#ffffff' },
  { hex: 0x99ddff, css: '#99ddff' },
  { hex: 0xc4a8ff, css: '#c4a8ff' },
  { hex: 0xff9ec7, css: '#ff9ec7' },
  { hex: 0x7eeed8, css: '#7eeed8' },
  { hex: 0xfdba74, css: '#fdba74' },
]

const STATUS_COLORS = {
  ok: { hex: 0x4ade80, css: '#4ade80' },
  err: { hex: 0x9ca3af, css: '#9ca3af' },
}

interface NodeRec {
  group: THREE.Group
  sphere: THREE.Mesh
  ring: THREE.Mesh
  halo: THREE.Mesh
  label: THREE.Sprite
  data: PageType
  parent: NodeRec | null
  children: NodeRec[]
  spawnTime: number
  scale: number
  hoverScale: number
}

interface EdgeRec {
  line: THREE.Line
  from: NodeRec
  to: NodeRec
  progress: number
}

interface InitialStep {
  label: string
  status: 'done' | 'active' | 'pending'
  startedAtMs?: number
  endedAtMs?: number
}

const INITIAL_STEPS: InitialStep[] = [
  { label: '분석 서버 실행 중', status: 'pending' },
  { label: '사이트 분석 중', status: 'pending' },
  { label: '사이트 분석 완료', status: 'pending' },
  { label: 'AI 모델 로드 중', status: 'pending' },
  { label: '시나리오 생성 중', status: 'pending' },
  { label: '검증 및 준비', status: 'pending' },
]

function formatStepTime(s: InitialStep, now: number): string {
  if (s.startedAtMs == null) return '—'
  const end = s.endedAtMs ?? now
  const total = Math.max(0, Math.floor((end - s.startedAtMs) / 1000))
  const m = Math.floor(total / 60)
  const sec = total % 60
  return m > 0 ? `${m}분 ${sec}초` : `${sec}초`
}

// detailStage → 위 6단계 인덱스 매핑
//   0 분석 서버 실행   : PAGE_ANALYSIS_REQUESTED, ANALYSIS_SERVER_STARTING
//   1 사이트 분석 중   : SITE_ANALYZING, ANALYSIS_RESULT_CHECKING
//   2 사이트 분석 완료 : (transient — AI 단계 시작 시 자동으로 done 처리됨)
//   3 AI 모델 로드 중  : AI_SERVER_REQUESTED, AI_SERVER_STARTING, AI_SERVER_LOADING
//   4 시나리오 생성 중 : SCENARIO_GENERATING
//   5 검증 및 준비     : VALIDATING_AND_PREPARING, EXECUTE_REQUESTED, EXECUTE_SERVER_STARTING
const DETAIL_STAGE_TO_STEP: Record<string, number> = {
  PAGE_ANALYSIS_REQUESTED: 0,
  ANALYSIS_SERVER_STARTING: 0,
  SITE_ANALYZING: 1,
  ANALYSIS_RESULT_CHECKING: 1,
  AI_SERVER_REQUESTED: 3,
  AI_SERVER_STARTING: 3,
  AI_SERVER_LOADING: 3,
  SCENARIO_GENERATING: 4,
  VALIDATING_AND_PREPARING: 5,
  EXECUTE_REQUESTED: 5,
  EXECUTE_SERVER_STARTING: 5,
}

type LogTone = 'info' | 'ok' | 'warn' | 'normal'

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

function makeLabelSprite(
  data: PageType,
  paletteCss: string,
  isRoot: boolean,
): THREE.Sprite {
  const canvas = document.createElement('canvas')
  const dpr = 2
  const W = 600
  const H = 170
  canvas.width = W * dpr
  canvas.height = H * dpr
  const ctx = canvas.getContext('2d')!
  ctx.scale(dpr, dpr)

  const padX = 28
  ctx.font = '800 34px "Pretendard Variable", Pretendard, sans-serif'
  const titleW = ctx.measureText(data.type).width
  ctx.font = '500 26px "Pretendard Variable", Pretendard, sans-serif'
  const urlW = ctx.measureText(data.url).width
  const contentW = Math.max(titleW, urlW)
  const boxW = Math.min(contentW + padX * 2 + 22, W - 4)
  const boxH = 132
  const boxX = (W - boxW) / 2
  const boxY = (H - boxH) / 2

  ctx.shadowColor = 'rgba(0,0,0,0.9)'
  ctx.shadowBlur = 22
  ctx.shadowOffsetY = 4
  ctx.fillStyle = '#080e1e'
  roundRect(ctx, boxX, boxY, boxW, boxH, 20)
  ctx.fill()

  ctx.shadowColor = 'transparent'
  ctx.shadowBlur = 0
  ctx.shadowOffsetY = 0

  ctx.strokeStyle = paletteCss
  ctx.lineWidth = 3
  roundRect(ctx, boxX, boxY, boxW, boxH, 20)
  ctx.stroke()

  ctx.fillStyle = paletteCss
  ctx.beginPath()
  ctx.arc(boxX + 22, boxY + 44, 6.5, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#ffffff'
  ctx.font = '800 34px "Pretendard Variable", Pretendard, sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(data.type, boxX + 40, boxY + 44)

  ctx.fillStyle = 'rgba(220, 235, 255, 0.78)'
  ctx.font = '500 26px "Pretendard Variable", Pretendard, sans-serif'
  ctx.fillText(data.url, boxX + 22, boxY + 96)

  const tex = new THREE.CanvasTexture(canvas)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  })
  const sprite = new THREE.Sprite(mat)
  const s = isRoot ? 0.21 : 0.16
  sprite.scale.set(W * s, H * s, 1)
  // 다른 노드의 halo/ring(투명 객체)이 라벨 위에 덧칠되지 않도록 가장 마지막에
  // 그리게 한다. depthTest=false로도 transparent pass의 정렬을 이기지 못함.
  sprite.renderOrder = 999
  return sprite
}

function easeOut(t: number) {
  return 1 - Math.pow(1 - t, 3)
}

function getDepth(n: NodeRec): number {
  let d = 0
  let c: NodeRec | null = n
  while (c?.parent) {
    d++
    c = c.parent
  }
  return d
}

interface SelectedNodeInfo {
  data: PageType
  depth: number
}

interface AnalysisGraphNode extends PageType {
  id: string
  parent: string | null
  // 동일 페이지가 여러 부모에서 발견된 경우, 1차 parent 외 추가 부모 id 리스트.
  // 렌더링은 parent 로 1차 엣지를 그린 뒤 extraParents 의 각 parent 에 대해서도
  // 보조 엣지를 그린다. 노드 중복 생성 대신 다중 엣지로 표현.
  extraParents?: string[]
}

interface AnalysisLocationState {
  url?: string
  reportId?: string
}

// 객체 트리를 훑어서 'screenshot' / 'thumbnail' / 'preview' / 'image' 등의 키에
// 매핑된 첫 번째 URL 문자열을 반환한다. 백엔드가 어떤 키로 내려주는지 모를 때
// 광범위하게 잡아내기 위한 fallback.
function findScreenshotUrl(obj: unknown, depth = 0): string | null {
  if (depth > 6 || obj == null || typeof obj !== 'object') return null
  for (const [rawKey, value] of Object.entries(obj as Record<string, unknown>)) {
    const key = rawKey.toLowerCase()
    if (
      typeof value === 'string' &&
      value.trim().length > 0 &&
      (key.includes('screenshot') ||
        key.includes('thumbnail') ||
        key.includes('preview') ||
        (key.includes('image') && key.includes('url')) ||
        (key.endsWith('_url') && key.includes('shot')))
    ) {
      return value
    }
    if (value && typeof value === 'object') {
      const nested = findScreenshotUrl(value, depth + 1)
      if (nested) return nested
    }
  }
  return null
}

function normalizeUrlForMatch(value?: string | null): string {
  if (!value) return ''
  const raw = value.trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    url.hash = ''
    if (url.pathname !== '/') {
      url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    }
    return url.toString().replace(/\/$/, '').toLowerCase()
  } catch {
    return raw.replace(/\/+$/, '').toLowerCase()
  }
}

function urlsMatch(a?: string | null, b?: string | null): boolean {
  const left = normalizeUrlForMatch(a)
  const right = normalizeUrlForMatch(b)
  return !!left && !!right && left === right
}

function derivePageType(pageUrl: string): string {
  const path = (() => {
    try {
      return new URL(pageUrl).pathname.toLowerCase()
    } catch {
      return pageUrl.toLowerCase()
    }
  })()
  if (path === '/' || path === '') return 'ROOT'
  if (path.includes('login') || path.includes('auth')) return 'AUTH'
  if (path.includes('search')) return 'SEARCH'
  if (path.includes('product') || path.includes('item')) return 'PRODUCT'
  if (path.includes('cart')) return 'CART'
  if (path.includes('checkout') || path.includes('payment')) return 'PAYMENT'
  if (path.includes('profile') || path.includes('mypage')) return 'USER'
  return 'PAGE'
}

function buildAnalysisGraph(
  detail: QaReportDetail | null,
  pages: QaPage[],
  fallbackUrl?: string,
): AnalysisGraphNode[] {
  const graph = detail?.pageGraph

  if (graph?.nodes?.length) {
    // 동일 child 에 여러 edge 가 있을 수 있다 (페이지가 여러 부모에서 도달 가능).
    // 첫 edge 의 from 을 1차 parent, 나머지는 extraParents 로 보존.
    const parentsByChild = new Map<string | number, (string | number)[]>()
    graph.edges?.forEach((edge) => {
      const list = parentsByChild.get(edge.to) ?? []
      list.push(edge.from)
      parentsByChild.set(edge.to, list)
    })
    const ids = new Set<string | number>(graph.nodes.map((node) => node.id))

    return graph.nodes.map((node, index) => {
      const candidateUrls = [node.url, fallbackUrl].filter(Boolean)
      const matchedPage = pages.find(
        (page) =>
          page.pageId === node.pageId ||
          candidateUrls.some((candidate) => urlsMatch(page.pageUrl, candidate)),
      )
      const nodeScreenshotUrl = findScreenshotUrl(node)
      const rawParents = parentsByChild.get(node.id) ?? []
      const validParents = rawParents
        .filter((p) => p != null && ids.has(p))
        .map((p) => String(p))
      const validParent = validParents[0] ?? null
      const extras = validParents.slice(1)
      const url = node.url || matchedPage?.pageUrl || fallbackUrl || '/'
      const status =
        node.status ||
        (matchedPage?.parseStatus === 'DONE'
          ? '200'
          : matchedPage?.parseStatus || 'UNKNOWN')

      return {
        id: String(node.id ?? matchedPage?.pageId ?? index),
        parent: validParent,
        extraParents: extras.length ? extras : undefined,
        name: node.title || url,
        type: node.type || derivePageType(url),
        status,
        url,
        isError: node.isError ?? matchedPage?.parseStatus === 'FAILED',
        screenshotUrl: nodeScreenshotUrl ?? matchedPage?.screenshotUrl ?? null,
      }
    })
  }

  if (pages.length) {
    const rootUrl = fallbackUrl || detail?.targetUrl || pages[0].pageUrl
    const rootId = 'root'
    const rootPage =
      pages.find((page) => urlsMatch(page.pageUrl, rootUrl)) ?? pages[0]
    return [
      {
        id: rootId,
        parent: null,
        name: rootUrl,
        type: 'ROOT',
        status: '200',
        url: rootUrl,
        isError: false,
        screenshotUrl: rootPage?.screenshotUrl ?? null,
      },
      ...pages.map((page) => ({
        id: String(page.pageId),
        parent: rootId,
        name: page.pageUrl,
        type: derivePageType(page.pageUrl),
        status: page.parseStatus === 'DONE' ? '200' : page.parseStatus,
        url: page.pageUrl,
        isError: page.parseStatus === 'FAILED',
        screenshotUrl: page.screenshotUrl ?? null,
      })),
    ]
  }

  return []
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function readString(record: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return undefined
}

function normalizeEventPages(value: unknown): QaPage[] {
  if (!Array.isArray(value)) return []

  return value.flatMap((item, index) => {
    const record = asRecord(item)
    if (!record) return []

    const pageUrl = readString(record, ['pageUrl', 'page_url', 'url', 'representativeUrl'])
    if (!pageUrl) return []

    const rawPageId = record.pageId ?? record.page_id ?? record.pageIndex ?? record.index
    const pageId = typeof rawPageId === 'number' ? rawPageId : index + 1
    const parseStatus =
      readString(record, ['parseStatus', 'parse_status', 'status']) ?? 'DONE'

    return [
      {
        pageId,
        pageUrl,
        parseStatus,
        screenshotUrl: readString(record, ['screenshotUrl', 'screenshot_url']) ?? null,
        pageAnalysis: null,
      },
    ]
  })
}

function normalizeEventGraphNodes(value: unknown): QaPageGraphNode[] {
  if (!Array.isArray(value)) return []

  return value.flatMap((item, index) => {
    const record = asRecord(item)
    if (!record) return []

    const id = record.id ?? record.dedupKey ?? record.key ?? index
    const url = readString(record, ['url', 'pageUrl', 'page_url', 'representativeUrl'])
    const title = readString(record, ['title', 'label', 'displayPath', 'normalizedPath'])
    const status = readString(record, ['status', 'parseStatus', 'parse_status'])

    return [
      {
        id: String(id),
        url,
        title,
        type: url ? derivePageType(url) : undefined,
        status,
      },
    ]
  })
}

function normalizeEventGraphEdges(value: unknown): QaPageGraphEdge[] {
  if (!Array.isArray(value)) return []

  return value.flatMap((item) => {
    const record = asRecord(item)
    if (!record) return []

    const from = record.from ?? record.source ?? record.sourceId
    const to = record.to ?? record.target ?? record.targetId
    if (from == null || to == null) return []

    return [{ from: String(from), to: String(to) }]
  })
}

function buildAnalysisGraphFromEventData(
  data: unknown,
  fallbackUrl?: string,
): AnalysisGraphNode[] {
  const record = asRecord(data)
  if (!record) return []

  const graphRecord =
    asRecord(record.pageGraph) ??
    asRecord(record.graph) ??
    (Array.isArray(record.nodes) ? record : null)

  const pages = normalizeEventPages(record.pages)

  if (!graphRecord || !Array.isArray(graphRecord.nodes)) {
    return pages.length ? buildAnalysisGraph(null, pages, fallbackUrl) : []
  }

  const nodes = normalizeEventGraphNodes(graphRecord.nodes)
  const edges = normalizeEventGraphEdges(graphRecord.edges)

  return buildAnalysisGraph(
    {
      reportId: 0,
      userId: 0,
      targetUrl: fallbackUrl ?? '',
      summary: '',
      scenarioCount: 0,
      successCount: 0,
      failedCount: 0,
      totalDuration: 0,
      testBrowser: '',
      resultJson: null,
      metrics: null,
      pageGraph: {
        nodes,
        edges,
      },
      jiraBaseUrl: null,
      jiraProjectKey: null,
      jiraIssueType: null,
      createdAt: '',
    },
    pages,
    fallbackUrl,
  )
}

function buildSingleUrlGraph(pageUrl?: string): AnalysisGraphNode[] {
  if (!pageUrl) return []

  let host = 'target'
  try {
    host = new URL(pageUrl).host || host
  } catch {
    host = pageUrl
  }

  return [
    {
      id: 'root',
      parent: null,
      name: host,
      type: 'ROOT',
      status: 'ANALYZED',
      url: pageUrl,
      isError: false,
    },
    {
      id: `page:${pageUrl}`,
      parent: 'root',
      name: pageUrl,
      type: derivePageType(pageUrl),
      status: 'ANALYZED',
      url: pageUrl,
      isError: false,
    },
  ]
}

export default function AnalysisPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const state = (location.state ?? {}) as AnalysisLocationState
  const reportId =
    state.reportId ??
    (typeof window !== 'undefined' ? sessionStorage.getItem(REPORT_ID_KEY) : null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const [percent, setPercent] = useState(0)
  const [nodeCount, setNodeCount] = useState(0)
  const [steps, setSteps] = useState<InitialStep[]>(INITIAL_STEPS)
  const [eta, setEta] = useState('대기 중')
  const [detailStartMs, setDetailStartMs] = useState<number | null>(null)
  const [scenarioReady, setScenarioReady] = useState(false)
  const [abortConfirmOpen, setAbortConfirmOpen] = useState(false)
  const [aborting, setAborting] = useState(false)
  const [abortError, setAbortError] = useState<string | null>(null)
  // 시나리오 생성 실패 / 페이지 분석 실패 / pipeline FAILED 상태 — 모달로 알린다.
  const [failureModalOpen, setFailureModalOpen] = useState(false)
  const [failureReason, setFailureReason] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<SelectedNodeInfo | null>(null)
  const [graphNodes, setGraphNodes] = useState<AnalysisGraphNode[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())
  const hasActiveStep = useMemo(
    () => steps.some((s) => s.status === 'active'),
    [steps],
  )
  useEffect(() => {
    if (!hasActiveStep) return
    const id = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [hasActiveStep])
  const graphLoadedRef = useRef(false)
  const pageAnalysisDoneRef = useRef(false)
  const readyNotifiedRef = useRef(false)
  const progressRestoredRef = useRef(false)
  const incrementalActiveRef = useRef(false)
  const lastDetailStageRef = useRef<string | null>(null)
  const scenarioReadyRef = useRef(false)
  useEffect(() => {
    scenarioReadyRef.current = scenarioReady
  }, [scenarioReady])
  // WS (재)연결 시 pipeline-state 를 한 번 더 호출해 놓친 status 전환을 보강.
  const pipelineRefetchRef = useRef<(() => void) | null>(null)
  // WS 이벤트 → pipeline-state REST 동기화 디바운스 타이머.
  const refetchDebounceRef = useRef<number | null>(null)
  // 진행 단계의 최고치를 monotonic 하게 유지. 재시도(SCENARIO_GENERATING 으로
  // 백엔드가 status 되돌리는 경우) 가 와도 한 번 도달한 단계 아래로는 내려가지 않게.
  const maxStageIdxRef = useRef(0)
  // 실패 모달은 reportId 별로 최초 1회만 — 동일 reportId 에서 FAILED snapshot 과
  // SCENARIO_GENERATE_FAILED WS 가 둘 다 와도 중복 오픈 안 되게.
  const failureNotifiedRef = useRef(false)
  // READY_TO_EXECUTE / FAILED / CANCELLED 처럼 AnalysisPage 에서 더 이상 진행
  // 상태를 폴링할 필요가 없는 종결 상태.
  const pipelineTerminalRef = useRef(false)

  const markScenarioReady = () => {
    const now = Date.now()
    setSteps((prev) =>
      prev.map((s) => ({
        ...s,
        status: 'done',
        startedAtMs: s.startedAtMs ?? now,
        endedAtMs: s.endedAtMs ?? now,
      })),
    )
    maxStageIdxRef.current = INITIAL_STEPS.length - 1
    setPercent(100)
    setEta('완료')
    setScenarioReady(true)
    scenarioReadyRef.current = true
    progressRestoredRef.current = true
    pipelineTerminalRef.current = true
  }

  const markPipelineFailed = (reason: string | null, showModal = true) => {
    setEta(reason || '실패')
    progressRestoredRef.current = true
    pipelineTerminalRef.current = true
    if (showModal && !failureNotifiedRef.current) {
      failureNotifiedRef.current = true
      setFailureReason(reason)
      setFailureModalOpen(true)
    }
  }

  // Restore prior progress state from sessionStorage on mount / reportId change.
  // 새로고침 시 백엔드 Redis 스냅샷이 일시적으로 옛 detail_stage 를 돌려줘서
  // UI 가 단계 역행하는 문제를 막기 위해, 도달한 최고 단계 인덱스도 함께 복원한다.
  useEffect(() => {
    if (!reportId || typeof window === 'undefined') return
    // 새 reportId 진입 시 ratchet 을 일단 초기화 — 캐시가 있으면 아래에서 즉시 시드.
    maxStageIdxRef.current = 0
    pipelineTerminalRef.current = false
    progressRestoredRef.current = false
    try {
      const raw = sessionStorage.getItem(`autoqa.analysis.${reportId}`)
      if (!raw) return
      const data = JSON.parse(raw) as {
        steps?: InitialStep[]
        percent?: number
        eta?: string
        detailStartMs?: number | null
        scenarioReady?: boolean
        maxStageIdx?: number
      }
      if (Array.isArray(data.steps) && data.steps.length === INITIAL_STEPS.length) {
        setSteps(data.steps)
        progressRestoredRef.current = true
        // Seed the ratchet from restored steps (max index that's done or active).
        const derived = data.steps.reduce(
          (m, s, i) =>
            s.status === 'done' || s.status === 'active' ? Math.max(m, i) : m,
          -1,
        )
        if (derived >= 0) {
          maxStageIdxRef.current = Math.max(maxStageIdxRef.current, derived)
        }
      }
      // 명시적으로 캐시된 maxStageIdx 가 있으면 그것도 함께 반영.
      if (typeof data.maxStageIdx === 'number' && data.maxStageIdx >= 0) {
        maxStageIdxRef.current = Math.max(maxStageIdxRef.current, data.maxStageIdx)
      }
      if (typeof data.percent === 'number') setPercent(data.percent)
      if (typeof data.eta === 'string' && data.eta) setEta(data.eta)
      if (data.detailStartMs === null || typeof data.detailStartMs === 'number') {
        setDetailStartMs(data.detailStartMs)
      }
      if (typeof data.scenarioReady === 'boolean') setScenarioReady(data.scenarioReady)
      // 다른 탭/페이지에서 완료 이벤트를 받고 돌아온 경우: WS가 지나간 이벤트를
      // replay하지 않으니, 캐시에서 완료 플래그를 보면 step/percent/eta를
      // 완료 상태로 강제 설정한다.
      if (data.scenarioReady === true) {
        readyNotifiedRef.current = true
        scenarioReadyRef.current = true
        setSteps((prev) => prev.map((s) => ({ ...s, status: 'done' })))
        setPercent(100)
        setEta('완료')
        progressRestoredRef.current = true
        maxStageIdxRef.current = INITIAL_STEPS.length - 1
      }
    } catch {
      // ignore corrupt cache
    }
  }, [reportId])

  // Persist progress state to sessionStorage so refresh / re-entry keeps it.
  // maxStageIdx 도 같이 저장해서 ratchet 이 새로고침을 가로질러 유지되게 한다.
  useEffect(() => {
    if (!reportId || typeof window === 'undefined') return
    try {
      sessionStorage.setItem(
        `autoqa.analysis.${reportId}`,
        JSON.stringify({
          steps,
          percent,
          eta,
          detailStartMs,
          scenarioReady,
          maxStageIdx: maxStageIdxRef.current,
        }),
      )
    } catch {
      // ignore quota
    }
  }, [reportId, steps, percent, eta, detailStartMs, scenarioReady])

  // Persist the rendered graph so refresh/re-entry keeps the visualization.
  useEffect(() => {
    if (!reportId || typeof window === 'undefined') return
    if (!graphNodes.length) return
    try {
      sessionStorage.setItem(`autoqa.graph.${reportId}`, JSON.stringify(graphNodes))
    } catch {
      // ignore quota
    }
  }, [reportId, graphNodes])

  // 마운트/리포트 변경 시 Redis 스냅샷(GET /pipeline-state)으로 진행 상태 복원.
  // WS는 구독 이후 이벤트만 받기 때문에, /main 등에서 시간을 보내다 돌아온 경우
  // 지나간 단계가 UI에 반영되지 않는 문제를 이 호출로 해결한다.
  useEffect(() => {
    if (!reportId) return
    let cancelled = false

    // 스크린샷 URL은 분석 중 WS 이벤트(screenshotPresignedUrl)에서 노드에 직접
    // 채워진다. QaReport 엔티티는 QA 실행 완료 후에야 DB에 커밋되므로,
    // /pages REST 호출은 이 화면에서는 항상 404 — 제거.

    const applyPipelineState = (data: PipelineStateResponse) => {
      const status = data.status
      // 사용자가 이미 분석 이후 단계로 넘어간 상태에서 /analysis 로 재진입한 경우 —
      // 분석 완료 화면을 띄울 게 아니라 곧장 해당 단계 페이지로 보낸다.
      // (정상 동선에서는 MainPage 의 "진행 상황 보기" 가 미리 분기하지만,
      //  URL 직접 입력 / 새로고침 등 우회 진입의 안전망)
      if (status === 'EXECUTING') {
        pipelineTerminalRef.current = true
        navigate(`/qa/progress/${reportId}`, { replace: true })
        return
      }
      if (status === 'COMPLETED') {
        pipelineTerminalRef.current = true
        navigate(`/qa/result/${reportId}`, { replace: true })
        return
      }
      if (status === 'READY_TO_EXECUTE') {
        // READY_TO_EXECUTE 는 분석이 끝나고 "시나리오 보기" 버튼이 떠 있는
        // 정상 상태 — AnalysisPage 자체가 유효한 화면이다. 자동 이동시키면
        // 사용자가 보고 있던 화면이 새로고침마다 강제로 /qa/scenario 로 점프해
        // 깜빡임이 생긴다. 여기서는 SCENARIO_GENERATE_DONE 핸들러와 동일한
        // 상태 복원만 수행하고, /qa/scenario 이동은 사용자가 버튼으로 직접.
        // 단, 이미 ready 상태로 진입한 경우(=새로고침/재진입)에만 알림을 억제한다.
        // mid-analysis 에서 폴링이 WS 이벤트보다 먼저 이 분기를 타면 라이브 전이도
        // 묵살돼 "시나리오 보기" 버튼은 떠도 데스크톱 알림이 안 뜨는 버그가 생긴다.
        if (scenarioReadyRef.current) {
          readyNotifiedRef.current = true
        }
        markScenarioReady()
        return
      }
      // 여기 도달했다면 분석/시나리오 생성 중이거나 FAILED/CANCELLED.

      // SCENARIO_GENERATING 이면 그래프 폴링 로직이 동작하도록 플래그를 켠다
      // (WS 이펙트의 setInterval 이 REST 에서 그래프를 끌어옴).
      if (status === 'SCENARIO_GENERATING') {
        pageAnalysisDoneRef.current = true
      }

      if (status === 'FAILED' || status === 'CANCELLED') {
        const reason =
          data.failure_reason || (status === 'CANCELLED' ? '취소됨' : '실패')
        markPipelineFailed(
          status === 'FAILED' ? data.failure_reason ?? reason : reason,
          status === 'FAILED',
        )
        return
      }

      // 진행 중 — detail_stage / detail_order / detail_message로 step·percent·eta 복원
      if (data.detail_stage) {
        const stepIdx = DETAIL_STAGE_TO_STEP[data.detail_stage]
        if (typeof stepIdx === 'number') {
          // 재시도 시 backend 가 detail_stage 를 이전 단계로 되돌려도 UI 는
          // 한 번 도달한 최고 단계를 유지한다 (setStage 와 동일 정책).
          const effective = Math.max(stepIdx, maxStageIdxRef.current)
          maxStageIdxRef.current = effective
          const now = Date.now()
          setSteps((prev) =>
            prev.map((s, i) => {
              const newStatus: 'done' | 'active' | 'pending' =
                i < effective ? 'done' : i === effective ? 'active' : 'pending'
              const next: InitialStep = { ...s, status: newStatus }
              if (newStatus !== 'pending' && next.startedAtMs == null) {
                next.startedAtMs = now
              }
              if (newStatus === 'done' && next.endedAtMs == null) {
                next.endedAtMs = now
              }
              return next
            }),
          )
          lastDetailStageRef.current = data.detail_stage
        }
      }
      if (typeof data.detail_order === 'number' && data.detail_order !== 900) {
        setPercent(Math.max(0, Math.min(100, data.detail_order)))
      }
      if (data.detail_message) setEta(data.detail_message)
      if (data.detail_updated_at) {
        const ts = new Date(data.detail_updated_at).getTime()
        if (Number.isFinite(ts)) setDetailStartMs(ts)
      }
      progressRestoredRef.current = true
    }

    const fetchOnce = () => {
      qaApi
        .getPipelineState(reportId)
        .then((data) => {
          if (cancelled || !data) return
          applyPipelineState(data)
        })
        .catch((err: unknown) => {
          if (cancelled) return
          // 404 = TTL 만료, 그 외 = 네트워크 오류. 기존 캐시/WS로 진행.
          // eslint-disable-next-line no-console
          console.warn('[QA pipeline-state] 복원 실패', err)
        })
    }

    fetchOnce()
    // WS connect 시점에 한 번 더 보강 호출하기 위해 ref 에 보관.
    pipelineRefetchRef.current = fetchOnce

    return () => {
      cancelled = true
      pipelineRefetchRef.current = null
    }
  }, [reportId])

  // Fire desktop notification whenever scenarioReady transitions to true
  useEffect(() => {
    if (!scenarioReady) return
    if (readyNotifiedRef.current) return
    readyNotifiedRef.current = true
    void showDesktopNotification({
      title: 'QA 분석 완료',
      body: '시나리오 검토 후 다음 단계를 진행하세요.',
      tag: `qa-ready-${reportId}`,
      onClick: () => {
        navigate('/analysis', { state: { reportId, url: state.url } })
      },
    })
  }, [scenarioReady, reportId, navigate, state.url])

  // ============ WebSocket subscription driven by reportId ============
  useEffect(() => {
    if (!reportId) return
    graphLoadedRef.current = false
    pageAnalysisDoneRef.current = false
    // 이미 ready 상태로 들어온 경우(=캐시에 scenarioReady=true) 만 알림 억제.
    // progressRestoredRef 는 "캐시가 어떤 형태로든 존재" 까지 포함하기 때문에
    // mid-analysis 캐시에서 들어오면 readyNotifiedRef 가 잘못 true 가 돼버려,
    // 그 뒤에 진짜 완료 이벤트가 와도 알림이 뜨지 않는 버그를 유발.
    readyNotifiedRef.current = scenarioReadyRef.current
    incrementalActiveRef.current = false
    lastDetailStageRef.current = null
    // 새로고침 시 restore 이펙트가 sessionStorage 에서 ratchet 을 시드해 둔다.
    // 여기서 무조건 0 으로 되돌리면 그 시드가 깨지면서 단계가 역행하므로,
    // restore 가 시드한 값(=>0) 은 그대로 둔다. 시드가 없으면 자동으로 0.
    failureNotifiedRef.current = false
    pipelineTerminalRef.current = false

    // Restore the previously rendered graph from session cache.
    // 같은 탭 새로고침은 sessionStorage로, 새 탭/다른 브라우저에서의 진입은
    // 백엔드가 구독 시점에 ANALYSIS_PAGE_COMPLETED 이벤트를 Redis에서 replay해주므로
    // 두 경로 모두 복원된다. 캐시는 즉시 표시용, replay는 권위 있는 소스.
    let restoredFromCache = false
    try {
      const raw = sessionStorage.getItem(`autoqa.graph.${reportId}`)
      if (raw) {
        const cached = JSON.parse(raw) as AnalysisGraphNode[]
        if (Array.isArray(cached) && cached.length) {
          setGraphNodes(cached)
          setNodeCount(cached.length)
          graphLoadedRef.current = true
          incrementalActiveRef.current = true
          restoredFromCache = true
        }
      }
    } catch {
      // ignore corrupt cache
    }
    if (!restoredFromCache) setGraphNodes([])

    const pushLog = (_tone: LogTone, _text: string) => {
      // no-op (WS event logging 제거됨)
    }

    const setStage = (stageIdx: number) => {
      // 재시도로 detail_stage 가 이전 단계로 되돌아오는 경우(예: 백엔드가
      // SCENARIO_GENERATING 으로 status 리셋)에도 UI 는 이미 도달한 최고 단계를
      // 유지한다. "검증 및 준비"(idx 5) 까지 갔다면 재시도 중에도 5 로 고정.
      const effective = Math.max(stageIdx, maxStageIdxRef.current)
      maxStageIdxRef.current = effective
      const now = Date.now()
      setSteps((prev) =>
        prev.map((s, i) => {
          const newStatus: 'done' | 'active' | 'pending' =
            i < effective ? 'done' : i === effective ? 'active' : 'pending'
          const next: InitialStep = { ...s, status: newStatus }
          if (newStatus !== 'pending' && next.startedAtMs == null) {
            next.startedAtMs = now
          }
          if (newStatus === 'done' && next.endedAtMs == null) {
            next.endedAtMs = now
          }
          return next
        }),
      )
    }

    const loadAnalysisGraph = async (
      reason: string,
      options: { force?: boolean } = {},
    ) => {
      try {
        if (!options.force) {
          const reports = await qaApi.getReports()
          const reportExists = reports.some((report) => report.report_id === reportId)
          if (!reportExists) return false
        }

        const [detailResult, pagesResult] = await Promise.allSettled([
          qaApi.getReport(reportId),
          qaApi.getReportPages(reportId),
        ])
        const detail =
          detailResult.status === 'fulfilled' ? detailResult.value : null
        const pages =
          pagesResult.status === 'fulfilled' ? pagesResult.value.pages : []
        const nextGraph = buildAnalysisGraph(detail, pages, state.url)

        if (!nextGraph.length) return false

        graphLoadedRef.current = true
        setGraphNodes(nextGraph)
        setNodeCount(nextGraph.length)
        pushLog('ok', `GRAPH ${reason} · ${nextGraph.length} pages mapped`)
        return true
      } catch (error) {
        pushLog(
          'warn',
          `GRAPH load failed · ${error instanceof Error ? error.message : 'unknown error'}`,
        )
        return false
      }
    }

    const applyGraph = (nextGraph: AnalysisGraphNode[], reason: string) => {
      if (!nextGraph.length) return false
      graphLoadedRef.current = true
      setGraphNodes(nextGraph)
      setNodeCount(nextGraph.length)
      pushLog('ok', `GRAPH ${reason} · ${nextGraph.length} pages mapped`)
      return true
    }

    const getEventStatus = (event: QaWsEvent) => {
      const data =
        event.data && typeof event.data === 'object'
          ? (event.data as Record<string, unknown>)
          : null
      const raw =
        data?.status ??
        data?.pipelineStatus ??
        data?.pipeline_status ??
        (event as unknown as Record<string, unknown>).status
      return typeof raw === 'string' ? raw.toUpperCase() : ''
    }

    const isReadyEvent = (event: QaWsEvent) => {
      const eventType = event.eventType.toUpperCase()
      const status = getEventStatus(event)
      return (
        eventType === 'SCENARIO_GENERATE_DONE' ||
        eventType === 'READY_TO_EXECUTE' ||
        status === 'READY_TO_EXECUTE'
      )
    }

    const isScenarioFailureEvent = (event: QaWsEvent) => {
      const eventType = event.eventType.toUpperCase()
      const status = getEventStatus(event)
      return (
        eventType === 'SCENARIO_GENERATE_FAILED' ||
        eventType === 'FAILED' ||
        (status === 'FAILED' && eventType !== 'PAGE_ANALYSIS_FAILED')
      )
    }

    const getEventMessage = (event: QaWsEvent) => {
      const data =
        event.data && typeof event.data === 'object'
          ? (event.data as Record<string, unknown>)
          : null
      const raw =
        data?.errorMessage ??
        data?.error_message ??
        data?.failureReason ??
        data?.failure_reason ??
        data?.detailMessage ??
        event.message
      return typeof raw === 'string' && raw.trim() ? raw : null
    }

    // 13단계 디테일 진행률 + 콜드스타트 메시지 처리 (모든 토픽 공통)
    const handleDetailStage = (event: QaWsEvent) => {
      const detail = event.data as PipelineDetailStageData | null
      if (!detail) return

      const pipelineStatus = (detail.status ?? '').toUpperCase()
      if (pipelineStatus === 'EXECUTING') {
        pipelineTerminalRef.current = true
        navigate(`/qa/progress/${reportId}`, { replace: true })
        return
      }
      if (pipelineStatus === 'COMPLETED') {
        pipelineTerminalRef.current = true
        navigate(`/qa/result/${reportId}`, { replace: true })
        return
      }
      if (pipelineStatus === 'READY_TO_EXECUTE') {
        markScenarioReady()
        return
      }
      if (pipelineStatus === 'FAILED' || pipelineStatus === 'CANCELLED') {
        const reason =
          detail.detailMessage ||
          event.message ||
          (pipelineStatus === 'CANCELLED' ? '취소됨' : '실패')
        markPipelineFailed(reason, pipelineStatus === 'FAILED')
        return
      }

      if (typeof detail.detailMessage !== 'string') return

      // 동일 스테이지의 반복(메시지 갱신/하트비트) 이벤트는 경과 타이머를
      // 리셋하지 않도록 한다. 스테이지가 실제로 바뀔 때만 detailStartMs를 갱신.
      const stageChanged = detail.detailStage !== lastDetailStageRef.current
      lastDetailStageRef.current = detail.detailStage
      if (stageChanged) {
        const ts = new Date(detail.detailUpdatedAt).getTime()
        setDetailStartMs(Number.isFinite(ts) ? ts : Date.now())
      }

      if (detail.detailOrder !== 900) {
        setPercent(detail.detailOrder)
      }

      if (detail.detailStage === 'FAILED' || detail.detailOrder === 900) {
        setEta('실패')
      } else {
        setEta(detail.detailMessage)
      }

      const stepIdx = DETAIL_STAGE_TO_STEP[detail.detailStage]
      if (typeof stepIdx === 'number') setStage(stepIdx)

      pushLog('info', `▸ ${detail.detailMessage}`)
    }

    const maybeHandleDetail = (event: QaWsEvent) => {
      // Route any event that carries detailStage payload to the unified handler.
      // Covers both the legacy PIPELINE_DETAIL_STAGE_CHANGED wrapper and the new
      // direct detail-stage eventTypes (e.g. AI_SERVER_STARTING, SITE_ANALYZING…)
      const detail = event.data as PipelineDetailStageData | null
      if (detail && typeof detail.detailStage === 'string') {
        handleDetailStage(event)
        return true
      }
      return false
    }

    // WS 이벤트가 detailStage 페이로드를 안 가지고 올 때, 짧은 디바운스 후
    // pipeline-state REST 를 다시 받아 Redis 의 detail_stage 와 동기화한다.
    // 백엔드의 eventType → detail_stage 매핑 (QaPipelineDetailStage.fromAiEvent /
    // fromPlaywrightEvent) 을 프론트에 중복 구현하지 않기 위해, 항상 Redis 를 truth 로
    // 따라가는 방식.
    const syncFromRedis = () => {
      const fn = pipelineRefetchRef.current
      if (!fn) return
      if (refetchDebounceRef.current != null) {
        window.clearTimeout(refetchDebounceRef.current)
      }
      refetchDebounceRef.current = window.setTimeout(() => {
        refetchDebounceRef.current = null
        fn()
      }, 150)
    }

    const handlePageDiscover = (event: QaWsEvent) => {
      pushLog('normal', `EVENT ${event.eventType}`)
      if (isReadyEvent(event)) {
        markScenarioReady()
        pushLog('ok', `✓ 시나리오 생성 완료 · ${event.message ?? ''}`)
        return
      }
      if (isScenarioFailureEvent(event)) {
        const reason = getEventMessage(event)
        markPipelineFailed(reason)
        pushLog('warn', `⚠ 시나리오 생성 실패 · ${reason ?? ''}`)
        return
      }
      if (maybeHandleDetail(event)) return
      switch (event.eventType) {
        case 'PAGE_ANALYSIS_STARTED':
          setEta('페이지 분석 중')
          // 단계 변경은 Redis snapshot 을 다시 받아서 반영 — 백엔드의 eventType
          // → detail_stage 매핑을 프론트에 하드코딩하지 않는다.
          syncFromRedis()
          pushLog('info', `▸ 페이지 분석 시작 · ${event.message ?? ''}`)
          break
        case 'PAGE_ANALYSIS_DONE':
          syncFromRedis()
          // AI 모델 로드 단계로 명시적 전이 — Qwen3 콜드스타트가 충분히 빠를 때
          // AI_SERVER_* detail_stage 이벤트가 syncFromRedis 디바운스 사이에 사라져
          // step 3("AI 모델 로드 중")이 active 로 한 번도 안 들어가는 문제 회피.
          setStage(3)
          setPercent(50)
          pageAnalysisDoneRef.current = true
          // If realtime ANALYSIS_PAGE_COMPLETED events have been driving the
          // graph incrementally, don't overwrite it with the bulk payload.
          // 이 시점엔 QaReport 엔티티가 아직 커밋되지 않아 /pages가 404를 내므로
          // 머지 호출은 SCENARIO_GENERATE_DONE 때까지 미룬다. 실시간 이벤트의
          // screenshotPresignedUrl이 이미 노드에 박혀 있어 표시엔 문제 없음.
          if (!graphLoadedRef.current) {
            if (
              !applyGraph(
                buildAnalysisGraphFromEventData(event.data, state.url),
                'PAGE_ANALYSIS_DONE payload',
              )
            ) {
              applyGraph(buildSingleUrlGraph(state.url), 'PAGE_ANALYSIS_DONE url fallback')
            }
            void loadAnalysisGraph('PAGE_ANALYSIS_DONE', { force: true })
          }
          pushLog('ok', `✓ 페이지 분석 완료 · ${event.message ?? ''}`)
          break
        case 'PAGE_ANALYSIS_FAILED':
          setEta('실패')
          pushLog('warn', `⚠ 페이지 분석 실패 · ${event.message ?? ''}`)
          if (!failureNotifiedRef.current) {
            failureNotifiedRef.current = true
            setFailureReason(event.message ?? null)
            setFailureModalOpen(true)
          }
          break
      }
    }

    const handleScenarioGenerate = (event: QaWsEvent) => {
      pushLog('normal', `EVENT ${event.eventType}`)
      if (isReadyEvent(event)) {
        markScenarioReady()
        pushLog('ok', `✓ 시나리오 생성 완료 · ${event.message ?? ''}`)
        return
      }
      if (isScenarioFailureEvent(event)) {
        const reason = getEventMessage(event)
        markPipelineFailed(reason)
        pushLog('warn', `⚠ 시나리오 생성 실패 · ${reason ?? ''}`)
        return
      }
      if (maybeHandleDetail(event)) return
      switch (event.eventType) {
        case 'SCENARIO_GENERATE_STARTED':
          setEta('시나리오 생성 중')
          syncFromRedis()
          setPercent(70)
          pushLog('info', `▸ 시나리오 생성 시작 · ${event.message ?? ''}`)
          break
        case 'SCENARIO_GENERATE_FAILED':
          setEta('실패')
          pushLog('warn', `⚠ 시나리오 생성 실패 · ${event.message ?? ''}`)
          if (!failureNotifiedRef.current) {
            failureNotifiedRef.current = true
            setFailureReason(event.message ?? null)
            setFailureModalOpen(true)
          }
          break
      }
    }

    const handleExecute = (event: QaWsEvent) => {
      pushLog('normal', `EVENT ${event.eventType}`)
      if (isReadyEvent(event)) {
        markScenarioReady()
        pushLog('ok', `✓ 시나리오 생성 완료 · ${event.message ?? ''}`)
        return
      }
      if (isScenarioFailureEvent(event)) {
        const reason = getEventMessage(event)
        markPipelineFailed(reason)
        pushLog('warn', `⚠ 시나리오 생성 실패 · ${reason ?? ''}`)
        return
      }
      if (maybeHandleDetail(event)) {
        return
      }
    }

    const handleLog = (entry: QaLogEntry) => {
      const eventType = entry.eventType?.toUpperCase()
      const stage = entry.stage?.toUpperCase()
      if (
        eventType === 'SCENARIO_GENERATE_DONE' ||
        eventType === 'READY_TO_EXECUTE' ||
        stage === 'READY_TO_EXECUTE'
      ) {
        markScenarioReady()
        pushLog('ok', `✓ 시나리오 생성 완료 · ${entry.message ?? ''}`)
        return
      }
      if (eventType === 'SCENARIO_GENERATE_FAILED' || eventType === 'FAILED') {
        markPipelineFailed(entry.message || null)
        pushLog('warn', `⚠ 시나리오 생성 실패 · ${entry.message ?? ''}`)
        return
      }
      pushLog('normal', `[${entry.source}] ${entry.message}`)
    }

    // Playwright realtime events (eventVersion 2.4) — incremental graph updates
    const handlePlaywrightEvent = (event: PlaywrightRealtimeEvent) => {
      const eventType = event.eventType?.toUpperCase()
      const status = event.status?.toUpperCase()
      if (
        eventType === 'SCENARIO_GENERATE_DONE' ||
        eventType === 'READY_TO_EXECUTE' ||
        status === 'READY_TO_EXECUTE'
      ) {
        markScenarioReady()
        pushLog('ok', `✓ 시나리오 생성 완료 · ${event.message ?? ''}`)
        return
      }
      if (eventType === 'SCENARIO_GENERATE_FAILED' || eventType === 'FAILED') {
        markPipelineFailed(event.message ?? null)
        pushLog('warn', `⚠ 시나리오 생성 실패 · ${event.message ?? ''}`)
        return
      }

      if (event.message) pushLog('info', `▸ ${event.message}`)

      const renderIncrementalAnalysisPages = false
      if (
        renderIncrementalAnalysisPages &&
        event.eventType === 'ANALYSIS_PAGE_COMPLETED' &&
        event.analysis?.page
      ) {
        const page = event.analysis.page

        // Playwright 이벤트의 page.screenshotPresignedUrl 이 실제 키.
        // 다른 키로 내려오는 경우 대비해 후보 리스트 + 재귀 탐색 fallback도 둔다.
        const pageRec = page as unknown as Record<string, unknown>
        const artifactsRec = (event.artifacts ?? {}) as Record<string, unknown>
        const pickStr = (obj: Record<string, unknown>, keys: string[]) => {
          for (const k of keys) {
            const v = obj[k]
            if (typeof v === 'string' && v.trim()) return v
          }
          return null
        }
        const rtShot =
          pickStr(pageRec, [
            'screenshotPresignedUrl',
            'screenshot_presigned_url',
            'screenshotUrl',
            'screenshot_url',
            'screenshot',
            's3Url',
            's3_url',
            'imageUrl',
            'image_url',
          ]) ??
          pickStr(artifactsRec, [
            'screenshotPresignedUrl',
            'screenshot_presigned_url',
            'screenshotUrl',
            'screenshot_url',
            'screenshot',
            's3Url',
            's3_url',
            'pageScreenshot',
            'page_screenshot',
          ]) ??
          findScreenshotUrl(event)

        const isError = page.status !== 'analyzed_successfully'
        // URL 을 canonical node id 로 사용 — 동일 페이지가 여러 부모에서 발견되어
        // ANALYSIS_PAGE_COMPLETED 가 서로 다른 pageIndex 로 두 번 도착해도 한 노드로
        // 머지된다. URL 이 비면 pageIndex fallback.
        const nodeId = page.url || `page-${page.pageIndex}`
        // 부모도 URL 기반으로 우선 매칭 — discoveredFrom.url 이 비면 pageIndex fallback.
        const parentId =
          page.discoveredFrom?.url ??
          (page.discoveredFrom?.pageIndex != null
            ? `page-${page.discoveredFrom.pageIndex}`
            : null)
        incrementalActiveRef.current = true
        graphLoadedRef.current = true
        setGraphNodes((prev) => {
          // 동일 URL 노드를 우선 찾는다 (id 비교만으론 legacy 캐시(page-X) 와
          // 새 URL 기반 id 가 섞일 수 있음).
          const idx = prev.findIndex(
            (n) => n.id === nodeId || n.url === page.url,
          )
          if (idx >= 0) {
            const existing = prev[idx]
            // 새 부모가 기존 parent / extraParents / 자기 자신과 다르면 추가.
            const extras = new Set<string>(existing.extraParents ?? [])
            if (
              parentId &&
              parentId !== existing.parent &&
              parentId !== existing.id
            ) {
              extras.add(parentId)
            }
            const updated = prev.slice()
            updated[idx] = {
              ...existing,
              // 메타 갱신만 — id/parent 는 기존 값 유지
              name: page.title || page.url || existing.name,
              type: derivePageType(page.url),
              status: isError ? page.failureReason ?? 'ERROR' : 'ANALYZED',
              isError,
              screenshotUrl: rtShot ?? existing.screenshotUrl ?? null,
              extraParents: extras.size > 0 ? Array.from(extras) : undefined,
            }
            return updated
          }
          return [
            ...prev,
            {
              id: nodeId,
              parent: parentId,
              name: page.title || page.url,
              type: derivePageType(page.url),
              status: isError ? page.failureReason ?? 'ERROR' : 'ANALYZED',
              url: page.url,
              isError,
              screenshotUrl: rtShot ?? null,
            },
          ]
        })
      }

      if (event.eventType === 'ANALYSIS_ARTIFACTS_READY') {
        pageAnalysisDoneRef.current = true
        const nextGraph = buildAnalysisGraphFromEventData(event.analysis, state.url)
        if (nextGraph.length) {
          applyGraph(nextGraph, 'ANALYSIS_ARTIFACTS_READY')
        }
      }
    }

    const client = connectQaSocket(reportId, {
      onConnect: () => {
        if (!progressRestoredRef.current) {
          setEta('분석 요청됨')
        }
        pushLog('info', `▸ WebSocket 연결됨 · report ${reportId.slice(0, 8)}…`)
        // (재)연결 시점에 pipeline-state 재조회 — Redis 의 detail_stage 가
        // 진행 단계의 단일 진실 소스. 단계 초기화 (setStage) 는 여기서 안 한다.
        // scenarioReady 가 이미 true 면 호출 생략.
        if (!scenarioReadyRef.current) {
          pipelineRefetchRef.current?.()
        }
      },
      onSubscribe: (destination) => {
        pushLog('info', `SUBSCRIBE ${destination}`)
      },
      onPageDiscover: handlePageDiscover,
      onScenarioGenerate: handleScenarioGenerate,
      onExecute: handleExecute,
      onLog: handleLog,
      onPlaywrightEvent: handlePlaywrightEvent,
      onError: (e) => {
        pushLog('warn', `⚠ WebSocket 오류 · ${e instanceof Error ? e.message : '알 수 없음'}`)
      },
    })

    const pollId = window.setInterval(() => {
      if (!pageAnalysisDoneRef.current) return
      if (!graphLoadedRef.current) void loadAnalysisGraph('poll')
    }, 5000)

    // pipeline-state 주기 폴링 — WS 가 연결은 유지된 채 이벤트만 누락되는 경우
    // (네트워크 이슈 / 백엔드 publisher 일시 지연 등) 의 폴백.
    // 종결 상태(READY/COMPLETED/FAILED/CANCELLED) 도달하면 자동 중지.
    const statePollId = window.setInterval(() => {
      if (pipelineTerminalRef.current) return
      pipelineRefetchRef.current?.()
    }, 6000)

    // 탭이 백그라운드에서 돌아왔을 때도 곧장 동기화 — setInterval 이 throttle
    // 되는 일부 브라우저 대응.
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return
      if (pipelineTerminalRef.current) return
      pipelineRefetchRef.current?.()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      window.clearInterval(pollId)
      window.clearInterval(statePollId)
      document.removeEventListener('visibilitychange', onVisibility)
      if (refetchDebounceRef.current != null) {
        window.clearTimeout(refetchDebounceRef.current)
        refetchDebounceRef.current = null
      }
      client.deactivate()
    }
  }, [reportId, state.url])

  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return

    let disposed = false

    // ---------- Three.js scene setup ----------
    const w = canvas.clientWidth || 800
    const h = canvas.clientHeight || 600
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, w / h, 0.1, 1000)
    camera.position.set(0, 0, 380)
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer.setSize(w, h, false)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setClearColor(0x000000, 0)

    // Ambient background rings
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.08,
    })
    ;[80, 55, 30].forEach((r) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.4, 128), ringMat.clone())
      ring.rotation.x = Math.PI / 2
      scene.add(ring)
    })

    // Background star particles
    const pGeo = new THREE.BufferGeometry()
    const pts: number[] = []
    for (let i = 0; i < 600; i++) {
      const r = 40 + Math.random() * 120
      const t = Math.random() * Math.PI * 2
      const p = (Math.random() - 0.5) * Math.PI
      pts.push(r * Math.cos(p) * Math.cos(t), r * Math.sin(p), r * Math.cos(p) * Math.sin(t))
    }
    pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    scene.add(
      new THREE.Points(
        pGeo,
        new THREE.PointsMaterial({
          color: 0xffffff,
          size: 0.4,
          transparent: true,
          opacity: 0.5,
        }),
      ),
    )
    scene.add(new THREE.AmbientLight(0x808080, 0.8))
    const dl = new THREE.DirectionalLight(0xffffff, 0.6)
    dl.position.set(10, 10, 10)
    scene.add(dl)

    // ---------- Interaction state ----------
    let rotX = 0.3
    let rotY = 0.8
    let targetRotX = 0.3
    let targetRotY = 0.8
    let isDragging = false
    let dragStart = { x: 0, y: 0 }
    let rotStart = { x: 0, y: 0 }
    let zoom = 380
    let targetZoom = 380
    const ZOOM_MIN = 160
    const ZOOM_MAX = 720

    const raycaster = new THREE.Raycaster()
    const mouse = new THREE.Vector2()
    let hoveredNode: NodeRec | null = null

    const nodes: NodeRec[] = []
    const edges: EdgeRec[] = []

    const addNode = (parent: NodeRec | null, data: PageType, pos: THREE.Vector3) => {
      const isRoot = !parent
      const isErr = !!data.isError
      let depth = 0
      let c: NodeRec | null = parent
      while (c) {
        depth++
        c = c.parent
      }
      const palette = isRoot
        ? DEPTH_COLORS[Math.min(depth, DEPTH_COLORS.length - 1)]
        : isErr
          ? STATUS_COLORS.err
          : STATUS_COLORS.ok

      const group = new THREE.Group()
      group.position.copy(pos)

      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(isRoot ? 17 : 8, 32, 32),
        new THREE.MeshBasicMaterial({ color: palette.hex, transparent: false, opacity: 1 }),
      )
      group.add(sphere)

      const halo = new THREE.Mesh(
        new THREE.SphereGeometry(isRoot ? 36 : 17, 32, 32),
        new THREE.MeshBasicMaterial({
          color: palette.hex,
          transparent: true,
          opacity: isRoot ? 0.4 : 0.35,
          side: THREE.BackSide,
        }),
      )
      group.add(halo)

      if (isRoot) {
        const outerHalo = new THREE.Mesh(
          new THREE.SphereGeometry(56, 32, 32),
          new THREE.MeshBasicMaterial({
            color: palette.hex,
            transparent: true,
            opacity: 0.18,
            side: THREE.BackSide,
          }),
        )
        group.add(outerHalo)

        const rootRing = new THREE.Mesh(
          new THREE.RingGeometry(26, 26.7, 96),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.65,
            side: THREE.DoubleSide,
          }),
        )
        rootRing.rotation.x = Math.PI / 2
        group.add(rootRing)

        const rootRing2 = new THREE.Mesh(
          new THREE.RingGeometry(31, 31.4, 96),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.35,
            side: THREE.DoubleSide,
          }),
        )
        rootRing2.rotation.x = Math.PI / 2
        rootRing2.rotation.z = Math.PI / 4
        group.add(rootRing2)
      }

      const ring = new THREE.Mesh(
        new THREE.RingGeometry(
          isRoot ? 21 : 13,
          isRoot ? 22 : 13.8,
          64,
        ),
        new THREE.MeshBasicMaterial({
          color: palette.hex,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
        }),
      )
      ring.rotation.x = Math.PI / 2 + (Math.random() - 0.5) * 0.6
      ring.rotation.z = Math.random() * Math.PI
      group.add(ring)

      const label = makeLabelSprite(data, palette.css, isRoot)
      label.position.set(0, isRoot ? 72 : 32, 0)
      // 페이지 수가 많을 때 노드 라벨이 서로 겹쳐 가독성이 떨어지는 문제 — 자식
      // 노드 라벨은 기본 hidden, 호버 시에만 표시 (animate 루프에서 토글).
      // 루트 라벨은 항상 노출해 진입점을 한눈에 인지하도록.
      label.visible = isRoot
      group.add(label)

      scene.add(group)

      const node: NodeRec = {
        group,
        sphere,
        ring,
        halo,
        label,
        data,
        parent,
        children: [],
        spawnTime: Date.now(),
        scale: 0,
        hoverScale: 1,
      }
      nodes.push(node)

      if (parent) {
        const lineMat = new THREE.LineBasicMaterial({
          color: isErr ? 0x9ca3af : 0x4ade80,
          transparent: true,
          opacity: 1,
        })
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          parent.group.position.clone(),
          pos.clone(),
        ])
        const line = new THREE.Line(lineGeo, lineMat)
        scene.add(line)
        edges.push({ line, from: parent, to: node, progress: 0 })
        parent.children.push(node)
      }

      // HUD updates (graph metrics only — progress / steps / logs come from WS)
      setNodeCount(nodes.length)

      return node
    }

    // Don't render any nodes until at least one page has been analyzed.
    // The first analyzed page (or graphNodes from REST) becomes the root.
    if (graphNodes.length > 0) {
      const byId = new Map(graphNodes.map((node) => [node.id, node]))
      const childrenByParent = new Map<string | null, AnalysisGraphNode[]>()
      graphNodes.forEach((node) => {
        const parent = node.parent && byId.has(node.parent) ? node.parent : null
        const list = childrenByParent.get(parent) ?? []
        list.push(node)
        childrenByParent.set(parent, list)
      })

      const rootFromGraph =
        childrenByParent.get(null)?.find((node) => node.url === state.url) ??
        childrenByParent.get(null)?.[0] ??
        graphNodes[0]

      // 실제 분석된 루트 페이지가 있으면 그 데이터(스크린샷·상태·타입)를
      // 가시적 루트에 그대로 사용한다. 없을 때만 synthetic placeholder.
      const rootUrl = state.url ?? '—'
      const rootData: PageType = rootFromGraph
        ? {
            name: rootFromGraph.name,
            type: rootFromGraph.type,
            status: rootFromGraph.status,
            url: rootFromGraph.url,
            isError: rootFromGraph.isError,
            screenshotUrl: rootFromGraph.screenshotUrl,
          }
        : {
            name: rootUrl,
            type: 'ROOT',
            status: '—',
            url: rootUrl,
          }
      const fallbackRoot = addNode(null, rootData, new THREE.Vector3(0, 0, 0))

      const recById = new Map<string, NodeRec>()
      if (rootFromGraph) recById.set(rootFromGraph.id, fallbackRoot)

      const placeChild = (
        parent: NodeRec,
        index: number,
        siblingCount: number,
      ) => {
        const depth = getDepth(parent) + 1
        // sibling 수가 많을수록 반경을 추가로 키워 노드 간 거리를 확보.
        // 4개 이상부터 1개당 +9, 너무 과하지 않게 최대치 캡.
        const siblingBoost = Math.min(70, Math.max(0, siblingCount - 4) * 6)
        const baseRadius = parent.parent ? 78 + depth * 14 : 150
        const radius = baseRadius + siblingBoost
        const rootOrbitScale = parent.parent
          ? 1
          : Math.min(1, 0.55 + (index % 5) * 0.11 + Math.floor(index / 5) * 0.06)
        // sibling 이 많을 때 spread 도 살짝 더 넓혀 angular 밀도를 낮춘다.
        const spread = Math.PI * (siblingCount > 8 ? 1.28 : 1.08)
        const singleChildTurn =
          siblingCount <= 1 && parent.parent
            ? (depth % 2 === 0 ? 0.5 : -0.5)
            : 0
        const base =
          !parent.parent
            ? index * Math.PI * (3 - Math.sqrt(5))
            : siblingCount <= 1
            ? singleChildTurn
            : (index / (siblingCount - 1) - 0.5) * spread
        const tilt =
          !parent.parent
            ? [-0.32, 0.16, 0.38, -0.14, -0.4, 0.3][index % 6]
            : siblingCount <= 1
            ? (depth % 2 === 0 ? 0.22 : -0.22)
            : ((index % 3) - 1) * 0.28

        let angle = base
        if (parent.parent) {
          const bias = parent.group.position
            .clone()
            .sub(parent.parent.group.position)
            .normalize()
          angle += Math.atan2(bias.x, bias.z)
        } else {
          angle += Math.PI * 0.18
        }

        const dir = new THREE.Vector3(
          Math.cos(tilt) * Math.sin(angle),
          Math.sin(tilt),
          Math.cos(tilt) * Math.cos(angle),
        )
        return parent.group.position.clone().add(dir.multiplyScalar(radius * rootOrbitScale))
      }

      const queue: Array<{ parentId: string | null; parentRec: NodeRec }> = [
        { parentId: rootFromGraph?.id ?? null, parentRec: fallbackRoot },
      ]

      while (queue.length) {
        const current = queue.shift()!
        const directChildren = childrenByParent.get(current.parentId) ?? []
        const orphanRoots =
          current.parentId === rootFromGraph?.id
            ? (childrenByParent.get(null) ?? []).filter(
                (node) => node.id !== rootFromGraph?.id,
              )
            : []
        const children = [...directChildren, ...orphanRoots]

        children.forEach((child, index) => {
          if (recById.has(child.id)) return
          const childRec = addNode(
            current.parentRec,
            child,
            placeChild(current.parentRec, index, children.length),
          )
          recById.set(child.id, childRec)
          queue.push({ parentId: child.id, parentRec: childRec })
        })
      }

      // BFS 가 끝난 뒤, 한 페이지가 여러 부모에서 도달 가능한 경우의 보조 엣지를
      // 그린다. 노드는 1차 parent 위치에 한 번만 배치되고, 추가 부모들에서는
      // 라인만 추가로 연결한다.
      graphNodes.forEach((node) => {
        if (!node.extraParents?.length) return
        const childRec = recById.get(node.id)
        if (!childRec) return
        node.extraParents.forEach((extraParentId) => {
          const parentRec = recById.get(extraParentId)
          if (!parentRec || parentRec === childRec) return
          const lineMat = new THREE.LineBasicMaterial({
            color: node.isError ? 0x9ca3af : 0x4ade80,
            transparent: true,
            // 보조 엣지는 1차 엣지보다 살짝 흐리게 — 시각적 우선순위 구분.
            opacity: 0.55,
          })
          const lineGeo = new THREE.BufferGeometry().setFromPoints([
            parentRec.group.position.clone(),
            childRec.group.position.clone(),
          ])
          const line = new THREE.Line(lineGeo, lineMat)
          scene.add(line)
          edges.push({ line, from: parentRec, to: childRec, progress: 0 })
        })
      })
    }

    // ---------- Interaction handlers ----------
    let downAt = { x: 0, y: 0 }
    const CLICK_THRESHOLD = 5

    const onMouseDown = (e: MouseEvent) => {
      isDragging = true
      dragStart = { x: e.clientX, y: e.clientY }
      downAt = { x: e.clientX, y: e.clientY }
      rotStart = { x: targetRotX, y: targetRotY }
    }
    const onMouseMove = (e: MouseEvent) => {
      if (isDragging) {
        targetRotY = rotStart.y + (e.clientX - dragStart.x) * 0.005
        targetRotX = rotStart.x + (e.clientY - dragStart.y) * 0.005
        targetRotX = Math.max(-1.3, Math.min(1.3, targetRotX))
        return
      }
      // hover detection — sphere 만 타겟. label 은 hover 시에만 visible 이 되므로
      // raycaster 의 target 으로 두면 invisible 상태에서도 hit 되어 의도 안 한 호버가 발동.
      const rect = canvas.getBoundingClientRect()
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(mouse, camera)
      const targets: THREE.Object3D[] = nodes.map((n) => n.sphere)
      const hit = raycaster.intersectObjects(targets, false)
      const newHovered = hit.length
        ? nodes.find((x) => x.sphere === hit[0].object) ?? null
        : null
      if (newHovered !== hoveredNode) {
        hoveredNode = newHovered
        canvas.style.cursor = newHovered ? 'pointer' : 'grab'
      }
    }
    const onMouseUp = (e: MouseEvent) => {
      const moved =
        Math.abs(e.clientX - downAt.x) + Math.abs(e.clientY - downAt.y)
      isDragging = false
      // Treat as a click only if cursor barely moved
      if (moved > CLICK_THRESHOLD) return
      // Raycaster pick
      const rect = canvas.getBoundingClientRect()
      // Reject clicks outside the canvas
      if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
      ) {
        return
      }
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(mouse, camera)
      const targets: THREE.Object3D[] = nodes.map((n) => n.sphere)
      const hit = raycaster.intersectObjects(targets, false)
      if (hit.length) {
        const n = nodes.find((x) => x.sphere === hit[0].object)
        if (n) setSelectedNode({ data: n.data, depth: getDepth(n) })
      }
    }
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const delta = e.deltaY * 0.18
      targetZoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, targetZoom + delta))
    }
    canvas.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    canvas.addEventListener('wheel', onWheel, { passive: false })

    // Zoom buttons
    const zoomIn = () => {
      targetZoom = Math.max(ZOOM_MIN, targetZoom - 35)
    }
    const zoomOut = () => {
      targetZoom = Math.min(ZOOM_MAX, targetZoom + 35)
    }
    const zoomReset = () => {
      targetZoom = 380
      targetRotX = 0.3
      targetRotY = 0.8
    }
    const zinBtn = container.querySelector<HTMLButtonElement>('[data-zoom="in"]')
    const zoutBtn = container.querySelector<HTMLButtonElement>('[data-zoom="out"]')
    const zresetBtn = container.querySelector<HTMLButtonElement>('[data-zoom="reset"]')
    zinBtn?.addEventListener('click', zoomIn)
    zoutBtn?.addEventListener('click', zoomOut)
    zresetBtn?.addEventListener('click', zoomReset)

    // Resize observer
    const handleResize = () => {
      if (disposed) return
      const ww = canvas.clientWidth
      const hh = canvas.clientHeight
      if (ww === 0 || hh === 0) return
      renderer.setSize(ww, hh, false)
      camera.aspect = ww / hh
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(handleResize)
    ro.observe(canvas)
    window.addEventListener('resize', handleResize)

    // ---------- Animation loop ----------
    let rafId = 0
    const animate = () => {
      if (disposed) return
      rafId = requestAnimationFrame(animate)
      rotX += (targetRotX - rotX) * 0.08
      rotY += (targetRotY - rotY) * 0.08
      if (!isDragging) targetRotY += 0.0012
      zoom += (targetZoom - zoom) * 0.12
      camera.position.z = zoom
      scene.rotation.x = rotX
      scene.rotation.y = rotY

      const now = Date.now()
      nodes.forEach((n) => {
        const age = (now - n.spawnTime) / 600
        n.scale = Math.min(1, age)
        const spawnScale = easeOut(n.scale)
        const hoverTarget = n === hoveredNode ? 1.35 : 1
        n.hoverScale += (hoverTarget - n.hoverScale) * 0.18
        n.group.scale.setScalar(spawnScale * n.hoverScale)
        const pulse = 1 + Math.sin(now * 0.003 + n.spawnTime * 0.001) * 0.08
        n.halo.scale.setScalar(pulse)
        n.ring.rotation.z += 0.006
        // 자식 노드 라벨은 호버 중인 노드에 한해서만 노출. 루트(parent==null)
        // 라벨은 항상 켜둔다 (진입점 표시).
        const isRootNode = !n.parent
        n.label.visible = isRootNode || n === hoveredNode
      })

      edges.forEach((e) => {
        e.progress = Math.min(1, e.progress + 0.03)
        const from = e.from.group.position
        const to = e.to.group.position
        const cur = from.clone().lerp(to, e.progress)
        const geo = e.line.geometry as THREE.BufferGeometry
        geo.setFromPoints([from, cur])
        const posAttr = geo.getAttribute('position') as THREE.BufferAttribute
        posAttr.needsUpdate = true
      })

      renderer.render(scene, camera)
    }
    animate()

    // ---------- Cleanup ----------
    return () => {
      disposed = true
      cancelAnimationFrame(rafId)
      canvas.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      canvas.removeEventListener('wheel', onWheel)
      window.removeEventListener('resize', handleResize)
      zinBtn?.removeEventListener('click', zoomIn)
      zoutBtn?.removeEventListener('click', zoomOut)
      zresetBtn?.removeEventListener('click', zoomReset)
      ro.disconnect()
      // Dispose three resources
      nodes.forEach((n) => {
        ;(n.sphere.geometry as THREE.BufferGeometry).dispose()
        ;(n.sphere.material as THREE.Material).dispose()
        ;(n.halo.geometry as THREE.BufferGeometry).dispose()
        ;(n.halo.material as THREE.Material).dispose()
        ;(n.ring.geometry as THREE.BufferGeometry).dispose()
        ;(n.ring.material as THREE.Material).dispose()
        const labelMat = n.label.material as THREE.SpriteMaterial
        labelMat.map?.dispose()
        labelMat.dispose()
      })
      edges.forEach((e) => {
        ;(e.line.geometry as THREE.BufferGeometry).dispose()
        ;(e.line.material as THREE.Material).dispose()
      })
      renderer.dispose()
    }
  }, [graphNodes, state.url])

  const totalElapsedText = useMemo(() => {
    const start = steps[0]?.startedAtMs
    if (start == null) return '—'
    const lastEnd = steps[steps.length - 1]?.endedAtMs
    const end = scenarioReady && lastEnd != null ? lastEnd : nowMs
    const sec = Math.max(0, Math.floor((end - start) / 1000))
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return m > 0 ? `${m}분 ${s}초` : `${s}초`
  }, [steps, scenarioReady, nowMs])

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
      <div className="qa3d-wrap">
        <section className="stage" aria-label="페이지 맵 분석 그래프" ref={containerRef}>
          <canvas ref={canvasRef} id="gen-three-canvas" />

          <div className="stage-overlay">
            <div className="stage-title">시나리오 합성 · 페이지 매핑 중</div>

            <div className="stage-hud-tr">
              <div className="big">{percent}%</div>
              <div>진행률</div>
              <div>
                페이지 · <span style={{ color: '#fff' }}>{nodeCount}</span>
              </div>
            </div>

            <div className="stage-coords">
              [ 탐색 중 · 드래그로 회전 · 휠로 확대/축소 ]
            </div>

            <div className="rep-zoom-ctrl" aria-label="그래프 확대 축소">
              <button type="button" className="rep-zoom-btn" data-zoom="in" aria-label="확대">
                +
              </button>
              <button
                type="button"
                className="rep-zoom-btn"
                data-zoom="reset"
                aria-label="초기화"
              >
                ⊙
              </button>
              <button type="button" className="rep-zoom-btn" data-zoom="out" aria-label="축소">
                −
              </button>
            </div>
          </div>
        </section>

        <div className="glass feed-panel">
          <div className="section-head">
            <div>
              <div className="section-title">분석 진행 상황</div>
              <div className="feed-total-elapsed">총 경과 {totalElapsedText}</div>
            </div>
            <div className="section-meta">{eta}</div>
          </div>

          <div className="log-steps">
            {steps.map((step, index) => (
              <div key={step.label} className={['step', step.status].join(' ')}>
                <div className="idx">
                  {step.status === 'done' ? '✓' : step.status === 'active' ? '' : index + 1}
                </div>
                <div className="step-name">{step.label}</div>
                <div className="step-time">{formatStepTime(step, nowMs)}</div>
              </div>
            ))}
          </div>

          <div className="feed-ctrl">
            {scenarioReady ? (
              <Button
                type="button"
                fullWidth
                className="btn primary ready"
                onClick={() => {
                  // REPORT_ID_KEY 는 /qa/scenario · /qa/progress 가드가 의존하므로
                  // 파이프라인이 진행되는 동안에는 유지. 분석 캐시만 정리.
                  if (typeof window !== 'undefined' && reportId) {
                    sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
                    sessionStorage.removeItem(`autoqa.progress.${reportId}`)
                    sessionStorage.removeItem(`autoqa.graph.${reportId}`)
                  }
                  navigate('/qa/scenario', {
                    state: { reportId, url: state.url },
                  })
                }}
              >
                시나리오 보기 →
              </Button>
            ) : (
              <Button
                type="button"
                fullWidth
                variant="danger"
                onClick={() => setAbortConfirmOpen(true)}
              >
                중단
              </Button>
            )}
          </div>
        </div>
      </div>

      {abortConfirmOpen && (
        <AbortConfirmModal
          submitting={aborting}
          error={abortError}
          onCancel={() => {
            if (aborting) return
            setAbortError(null)
            setAbortConfirmOpen(false)
          }}
          onConfirm={async () => {
            if (aborting) return
            const cleanupAndGo = () => {
              if (typeof window !== 'undefined') {
                sessionStorage.removeItem(REPORT_ID_KEY)
                if (reportId) {
                  sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
                  sessionStorage.removeItem(`autoqa.progress.${reportId}`)
                  sessionStorage.removeItem(`autoqa.graph.${reportId}`)
                }
              }
              setAbortConfirmOpen(false)
              navigate('/main')
            }
            if (!reportId) {
              cleanupAndGo()
              return
            }
            setAborting(true)
            setAbortError(null)
            try {
              await qaApi.cancel(reportId)
              cleanupAndGo()
            } catch (e: unknown) {
              const msg = e instanceof Error ? e.message : '중단 요청에 실패했습니다.'
              // 이미 종료된 파이프라인이거나 TTL 만료된 경우는 그냥 정리하고 이동
              if (
                msg.includes('이미 종료') ||
                msg.includes('not found') ||
                msg.toLowerCase().includes('cancelled')
              ) {
                cleanupAndGo()
                return
              }
              setAbortError(msg)
            } finally {
              setAborting(false)
            }
          }}
        />
      )}

      {selectedNode && (
        <NodeDetailModal node={selectedNode} onClose={() => setSelectedNode(null)} />
      )}

      {failureModalOpen && (
        <FailureModal
          reason={failureReason}
          onClose={() => {
            // 파이프라인은 이미 백엔드에서 FAILED 로 종결됐으므로 /cancel 호출 없이
            // 세션 캐시만 정리하고 메인으로 이동.
            if (typeof window !== 'undefined') {
              sessionStorage.removeItem(REPORT_ID_KEY)
              if (reportId) {
                sessionStorage.removeItem(`autoqa.analysis.${reportId}`)
                sessionStorage.removeItem(`autoqa.progress.${reportId}`)
                sessionStorage.removeItem(`autoqa.graph.${reportId}`)
              }
            }
            setFailureModalOpen(false)
            navigate('/main')
          }}
        />
      )}
    </div>
  )
}

interface AbortConfirmModalProps {
  onCancel: () => void
  onConfirm: () => void
  submitting?: boolean
  error?: string | null
}

function AbortConfirmModal({
  onCancel,
  onConfirm,
  submitting = false,
  error = null,
}: AbortConfirmModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel, submitting])

  return (
    <div
      className="modal-bg show"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel()
      }}
    >
      <div
        className="glass modal abort-confirm-modal"
        role="dialog"
        aria-modal
      >
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="modal-title">정말로 중단하시겠습니까?</div>
            <div className="abort-confirm-sub">
              진행 중인 분석을 중단하면 결과가 저장되지 않을 수 있습니다.
            </div>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onCancel}
            disabled={submitting}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        {error && (
          <div
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(255, 134, 153, 0.1)',
              boxShadow: 'inset 0 0 0 1px rgba(255, 134, 153, 0.3)',
              color: 'var(--err)',
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        <div className="abort-confirm-actions">
          <Button
            type="button"
            variant="ghost"
            fullWidth
            disabled={submitting}
            onClick={onCancel}
          >
            취소
          </Button>
          <Button
            type="button"
            variant="danger"
            fullWidth
            disabled={submitting}
            onClick={onConfirm}
          >
            {submitting ? '중단 중...' : '중단'}
          </Button>
        </div>
      </div>
    </div>
  )
}

interface FailureModalProps {
  reason: string | null
  onClose: () => void
}

function FailureModal({ reason, onClose }: FailureModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // AppLayout 의 main 요소가 `relative z-10` 으로 stacking context 를 만들기 때문에
  // 내부에서 렌더되면 modal-bg 의 z-index 200 이 부모 스택(=z-10) 안에서만 유효해
  // BrandLogo / 프로필 (z-50, AppLayout 직속) 위로 못 올라간다. portal 로
  // document.body 에 붙여 stacking context 를 탈출 — 헤더까지 backdrop 으로 가린다.
  const modal = (
    <div
      className="modal-bg show"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="glass modal"
        role="dialog"
        aria-modal
        style={{ width: '100%', maxWidth: 760, padding: '44px 40px' }}
      >
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="modal-title">페이지 분석에 실패했습니다</div>
            <div
              style={{
                marginTop: 14,
                fontFamily: 'var(--font-body)',
                fontSize: 15,
                color: 'rgba(220, 235, 255, 0.72)',
                lineHeight: 1.6,
                whiteSpace: 'nowrap',
              }}
            >
              재시도까지 모두 실패해 파이프라인이 중단되었습니다. 메인에서 다시 시작해 주세요.
            </div>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        {reason && (
          <div
            style={{
              marginTop: 16,
              padding: '10px 14px',
              borderRadius: 10,
              background: 'rgba(255, 134, 153, 0.1)',
              boxShadow: 'inset 0 0 0 1px rgba(255, 134, 153, 0.3)',
              color: 'var(--err)',
              fontSize: 13,
              wordBreak: 'break-word',
            }}
          >
            {reason}
          </div>
        )}

        <div style={{ marginTop: 40 }}>
          <Button type="button" variant="danger" fullWidth onClick={onClose}>
            메인으로
          </Button>
        </div>
      </div>
    </div>
  )

  if (typeof document === 'undefined') return modal
  return createPortal(modal, document.body)
}

interface NodeDetailModalProps {
  node: SelectedNodeInfo
  onClose: () => void
}

function NodeDetailModal({ node, onClose }: NodeDetailModalProps) {
  const [zoomed, setZoomed] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 라이트박스가 열려있을 때는 ESC가 라이트박스만 닫도록 양보.
      if (zoomed) return
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, zoomed])

  const { data } = node

  return (
    <div
      className="modal-bg show"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="glass modal node-detail-modal" role="dialog" aria-modal>
        <div className="modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="modal-url">{data.url}</div>
            <div className="modal-title">{data.name}</div>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="modal-tags">
          <span className="tag type">페이지 · {data.type}</span>
          <span className="tag">상태 · {data.status}</span>
        </div>

        <div className="modal-panel node-detail-panel" style={{ marginTop: 14 }}>
          <div className="mp-title">페이지 상세</div>
          {data.screenshotUrl ? (
            <img
              src={data.screenshotUrl}
              alt={`${data.name} 스크린샷`}
              className="clickable-img node-detail-screenshot"
              onClick={() => setZoomed(true)}
              style={{
                width: '100%',
                display: 'block',
                borderRadius: 10,
                boxShadow: 'inset 0 0 0 1px rgba(180, 220, 255, 0.18)',
                background: 'rgba(8, 14, 30, 0.6)',
              }}
            />
          ) : data.isError ? (
            <div className="m-summary">분석할 수 없는 페이지입니다</div>
          ) : (
            <div className="m-summary">분석 완료 후 표시됩니다</div>
          )}
        </div>
      </div>
      {zoomed && data.screenshotUrl && (
        <ImageLightbox
          src={data.screenshotUrl}
          alt={`${data.name} 스크린샷`}
          onClose={() => setZoomed(false)}
        />
      )}
    </div>
  )
}
