import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import * as THREE from 'three'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'
import {
  qaApi,
  type QaPage,
  type QaReportDetail,
  type QaScenario,
  type QaStep,
  type QaStepDetail,
} from '@/api/qaApi'

// ============ Report tree (24 nodes) ============
type NodeType =
  | 'LANDING'
  | 'AUTH'
  | 'SEARCH'
  | 'LIST'
  | 'PROMO'
  | 'STATIC'
  | 'PRODUCT'
  | 'CONTENT'
  | 'CART'
  | 'PAYMENT'
  | 'USER'
  | 'SUPPORT'

interface ReportNode {
  id: number
  parent: number | null
  name: string
  type: NodeType
  status: string
  url: string
  isError?: boolean
  isWarning?: boolean
  pageId?: number
}

// ============ Issue catalog ============
type Severity = 'high' | 'med' | 'low'

interface Issue {
  code: string
  severity: Severity
  page: string
  title: string
  desc: string
  tags: string[]
  location: string
  steps: string[]
  expected: string
  actual: string
  fixes: string[]
}

const ISSUES: Issue[] = [
  {
    code: 'ERR-502',
    severity: 'high',
    page: '/checkout',
    title: '결제 단계 진입 시 500 응답 · 재시도 불가',
    desc:
      '결제 폼 제출 시 백엔드 서버가 500 Internal Server Error를 반환합니다. 자동 재시도 로직이 돌더라도 동일한 오류가 반복되어 사용자가 결제를 완료할 수 없습니다. 세션 ID가 만료된 상태에서 재요청을 보내는 패턴이 관찰됩니다.',
    tags: ['HTTP 500', 'BACKEND', '재현 100%', '재시도 5회'],
    location:
      'POST /api/checkout/session\nx-request-id: 8af3-2c9d-1e44\nServer: nginx/1.24.0\nDuration: 2,847ms',
    steps: [
      '메인 페이지에서 상품 1개를 장바구니에 추가',
      '장바구니에서 "결제하기" 버튼 클릭',
      '결제 정보 입력 (카드 번호, CVC, 할부)',
      '"주문하기" 버튼 클릭',
      '500 응답 발생 → 페이지가 멈춤',
    ],
    expected: 'HTTP 200 응답과 함께 결제 완료 페이지로 리다이렉트',
    actual: 'HTTP 500 Internal Server Error\n{"error":"session_expired","trace_id":"8af3..."}',
    fixes: [
      '세션 만료 전 클라이언트에서 갱신 토큰 재발급 처리',
      '백엔드: 만료된 세션 ID에 대해 명확한 4xx 응답 반환',
      '재시도 로직에 지수 백오프 + 최대 시도 횟수 제한 추가',
      '사용자에게 명확한 에러 메시지와 다음 단계 안내 노출',
    ],
  },
  {
    code: 'ERR-OOM',
    severity: 'high',
    page: '/',
    title: '메인 페이지 무한 스크롤 중 메모리 누수 감지',
    desc:
      '메인 피드를 18초간 스크롤했을 때 JavaScript 힙 메모리가 42MB에서 312MB로 급증했습니다. 이미지 컴포넌트가 언마운트되지 않고 누적되는 것으로 보입니다. 모바일 디바이스에서 크래시 위험이 있습니다.',
    tags: ['MEMORY', 'PERFORMANCE', 'CRITICAL'],
    location: 'src/components/InfiniteFeed.jsx:128\nuseEffect cleanup 누락 추정',
    steps: [
      '메인 페이지 진입',
      '스크롤을 천천히 아래로 (약 18초)',
      'Chrome DevTools Performance 탭에서 메모리 측정',
      '힙 사이즈가 42MB → 312MB로 증가 확인',
    ],
    expected: '스크롤 후에도 메모리가 안정적으로 유지 (변동 폭 < 50MB)',
    actual: '스크롤 18초간 메모리 +270MB 증가\nDOM 노드 수 8,400개 누적',
    fixes: [
      'IntersectionObserver를 사용해 화면 밖 카드 언마운트',
      'useEffect cleanup 함수에서 이벤트 리스너 정리',
      '이미지 컴포넌트에 lazy unmount 또는 가상 스크롤 적용',
      'React DevTools Profiler로 컴포넌트 트리 검증',
    ],
  },
  {
    code: 'ERR-CLS',
    severity: 'high',
    page: '/login',
    title: '로그인 폼 CLS 0.31 · 엘리먼트 밀림으로 오클릭 위험',
    desc:
      'Cumulative Layout Shift(CLS) 점수가 0.31로 Core Web Vitals 임계값(0.1)을 크게 초과합니다. 로그인 버튼이 폰트 로드 후 14px 아래로 이동하면서, 클릭하려던 사용자가 다른 요소를 잘못 클릭할 위험이 있습니다.',
    tags: ['CWV', 'UX', 'A11Y'],
    location:
      'src/pages/Login.jsx + 폰트 @font-face 선언\n주요 시프트 원인: 비동기 폰트 로딩',
    steps: [
      '캐시를 비운 상태로 /login 진입',
      '페이지 로드 직후 (200ms 시점) 로그인 버튼 위치 확인',
      '폰트 로드 후 (1.4s 시점) 동일 버튼 위치 재확인',
      '두 시점 사이 14px 수직 이동 발생',
    ],
    expected: 'CLS 점수 < 0.1 (Good 등급 유지)',
    actual: 'CLS 0.31 (Poor 등급)\n로그인 버튼 14px 수직 이동',
    fixes: [
      'font-display: optional 또는 폰트 사전 로드 (preload) 적용',
      '폰트 로드 전 size-adjust로 메트릭 통일',
      '주요 컴포넌트에 명시적 width/height 지정으로 reserved space 확보',
      '히어로 영역 이미지/광고 슬롯 크기 사전 예약',
    ],
  },
  {
    code: 'WRN-A11Y',
    severity: 'med',
    page: '다수',
    title: '주요 버튼 12개에 aria-label 부재',
    desc:
      '아이콘만 있는 12개 버튼(검색, 메뉴, 닫기, 공유 등)에 텍스트 라벨이나 aria-label이 없어 스크린 리더 사용자가 기능을 인지할 수 없습니다. WCAG 2.1 AA 기준 위반.',
    tags: ['ACCESSIBILITY', 'WCAG 2.1', 'AA'],
    location:
      '/, /search, /product, /cart 페이지의 헤더 영역\n검출된 selectors: button.icon-btn, button.fab, ...',
    steps: [
      '페이지 진입 후 NVDA 또는 VoiceOver 활성화',
      'Tab 키로 헤더 영역 순회',
      '아이콘 버튼 다다를 시 "버튼"이라고만 읽힘 (기능 설명 없음)',
    ],
    expected: '"검색 버튼", "메뉴 열기" 등 기능을 설명하는 음성 안내',
    actual: '"버튼" 또는 빈 음성 안내\n12개 버튼이 동일하게 식별됨',
    fixes: [
      '각 아이콘 버튼에 aria-label="기능 설명" 속성 추가',
      '시각적으로 숨긴 텍스트 (sr-only 클래스) 활용 검토',
      'lighthouse-ci에 a11y 검사 추가하여 회귀 방지',
      '디자인 시스템 컴포넌트에서 의무 prop으로 강제',
    ],
  },
  {
    code: 'WRN-IMG',
    severity: 'med',
    page: '/, /product/*',
    title: '최적화되지 않은 이미지 파일 4개 (1.2MB+)',
    desc:
      '히어로 배너와 상품 썸네일 이미지 4개가 압축되지 않은 상태로 제공되어, 모바일 LCP(Largest Contentful Paint)가 1.4초 지연됩니다. 4G 환경에서 첫 화면 로드가 느려집니다.',
    tags: ['PERFORMANCE', 'LCP', 'MOBILE'],
    location:
      '/static/img/hero-banner.jpg (1.4MB)\n/static/img/promo-1.jpg (980KB)\n/static/img/promo-2.jpg (1.1MB)\n/static/img/feature.jpg (1.2MB)',
    steps: [
      '모바일 4G 시뮬레이션으로 / 진입',
      'Lighthouse Performance 측정',
      'LCP 메트릭 확인 → 4.2초 (목표 < 2.5s)',
      'Network 탭에서 큰 이미지 파일 식별',
    ],
    expected: 'LCP < 2.5s, 이미지 각 200KB 이하',
    actual: 'LCP 4.2s, 평균 이미지 1.2MB\n모바일 데이터 사용량 증가',
    fixes: [
      '이미지를 WebP/AVIF 포맷으로 변환',
      'srcset과 sizes로 디바이스별 적절한 해상도 제공',
      'Cloudflare Images 또는 imgix CDN 도입',
      '히어로 배너만 preload, 나머지는 lazy load',
    ],
  },
  {
    code: 'WRN-CONSOLE',
    severity: 'med',
    page: '/search',
    title: '콘솔 에러 누적 · React key prop 경고',
    desc:
      '검색 결과 페이지에서 동일한 React key prop 경고가 47회 발생합니다. 검색어 변경 시마다 결과 리스트 컴포넌트가 비효율적으로 재렌더링되고 있을 가능성이 높습니다.',
    tags: ['REACT', 'WARNING', 'CONSOLE'],
    location:
      'src/pages/Search/ResultList.jsx:42\nkey={index} 사용 → key={item.id}로 변경 필요',
    steps: [
      '/search 진입 후 검색어 입력',
      '브라우저 콘솔 열기 (F12)',
      '검색어를 3-4번 변경',
      '"Each child in a list should have a unique key" 경고 47회 누적',
    ],
    expected: '콘솔에 경고 0건',
    actual: 'Warning: Each child in a list should have a unique "key" prop. (×47)',
    fixes: [
      'key={index} 대신 안정적인 고유 ID 사용 (item.id)',
      'ESLint 규칙 react/jsx-key 활성화',
      'Pre-commit hook으로 콘솔 경고 검사',
    ],
  },
  {
    code: 'NFO-PERF',
    severity: 'low',
    page: '*',
    title: 'JS 번들 코드 스플릿 기회 식별',
    desc:
      '메인 JS 번들 크기가 842KB(gzip 후 268KB)로, 라우트별 분할이 가능합니다. 첫 로드 시 사용하지 않는 코드 약 35%가 다운로드되고 있습니다.',
    tags: ['BUNDLE', 'OPTIMIZATION', 'INFO'],
    location: 'webpack.config.js / vite.config.ts\nentry: { main: "./src/index.tsx" } (단일 청크)',
    steps: [
      'webpack-bundle-analyzer 실행',
      '메인 청크 사이즈 842KB 확인',
      '라우트별 코드 사용량 분석',
      '/admin, /report, /settings 코드가 모든 사용자에 다운로드되는 것 확인',
    ],
    expected: '메인 번들 < 300KB, 나머지는 라우트별 lazy 로드',
    actual: '단일 번들 842KB, 모든 사용자 동일 다운로드',
    fixes: [
      'React.lazy() 또는 동적 import()로 라우트별 분할',
      '관리자 페이지를 별도 청크로 분리',
      '큰 라이브러리 (chart.js, mapbox 등) lazy load',
      '캐싱 효율을 위한 vendor 청크 분리',
    ],
  },
]

// ============ Three.js helpers ============
type RNode = ReportNode & { children: RNode[] }

function colorFor(data: ReportNode) {
  if (data.isError) return { hex: 0xff4d6d, css: '#ff4d6d' }
  if (data.isWarning) return { hex: 0xfbbf24, css: '#fbbf24' }
  return { hex: 0x4ade80, css: '#4ade80' }
}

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
  data: ReportNode,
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
  ctx.fillStyle = 'rgba(8, 14, 30, 0.92)'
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

  if (data.isError) {
    const badgeText = data.status || 'ERR'
    ctx.font = '800 18px "Pretendard Variable", Pretendard, sans-serif'
    const bw = ctx.measureText(badgeText).width + 22
    ctx.fillStyle = '#ff4d6d'
    roundRect(ctx, boxX + boxW - bw - 12, boxY + 12, bw, 30, 8)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.fillText(badgeText, boxX + boxW - bw / 2 - 12, boxY + 28)
  }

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
  return sprite
}

interface SceneNodeRec {
  group: THREE.Group
  sphere: THREE.Mesh
  ring: THREE.Mesh
  halo: THREE.Mesh
  label: THREE.Sprite
  data: ReportNode
  curScale: number
}

function urlPath(u: string): string {
  try {
    const parsed = new URL(u)
    return parsed.pathname || '/'
  } catch {
    return u || '/'
  }
}

function deriveType(p: QaPage): NodeType {
  const path = urlPath(p.pageUrl).toLowerCase()
  if (path === '/' || path === '') return 'LANDING'
  if (path.includes('login') || path.includes('signin') || path.includes('auth')) return 'AUTH'
  if (path.includes('search')) return 'SEARCH'
  if (path.includes('product')) return 'PRODUCT'
  if (path.includes('cart')) return 'CART'
  if (path.includes('checkout') || path.includes('payment')) return 'PAYMENT'
  if (path.includes('profile') || path.includes('user') || path.includes('mypage')) return 'USER'
  if (path.includes('category') || path.includes('list')) return 'LIST'
  if (path.includes('review') || path.includes('content')) return 'CONTENT'
  if (path.includes('event') || path.includes('promo')) return 'PROMO'
  if (path.includes('policy') || path.includes('terms')) return 'STATIC'
  if (path.includes('support') || path.includes('faq') || path.includes('contact')) return 'SUPPORT'
  return 'CONTENT'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatCreatedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--'
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${pad2(m)}:${pad2(s)}`
}

function buildReportTree(detail: QaReportDetail | null, pages: QaPage[]): ReportNode[] {
  if (pages.length === 0) return []

  const graph = detail?.pageGraph
  // If backend gave us a real graph with nodes + edges, honour it
  if (graph && graph.nodes.length > 0) {
    const parentByChild = new Map<string | number, string | number | null>()
    graph.edges.forEach((e) => parentByChild.set(e.to, e.from))
    const ids = new Set<string | number>(graph.nodes.map((n) => n.id))
    return graph.nodes.map((n, i) => {
      const parent = parentByChild.has(n.id) ? parentByChild.get(n.id)! : null
      const isOrphan = parent != null && !ids.has(parent)
      const matchedPage = pages.find(
        (p) => p.pageId === n.pageId || p.pageUrl === n.url,
      )
      const status = n.status ?? (matchedPage?.parseStatus === 'DONE' ? '200' : '500')
      return {
        id: typeof n.id === 'number' ? n.id : i + 1,
        parent: parent == null || isOrphan ? null : (parent as number),
        name: n.title || n.url || matchedPage?.pageUrl || `PAGE ${i + 1}`,
        type: (n.type as NodeType) || (matchedPage ? deriveType(matchedPage) : 'CONTENT'),
        status,
        url: n.url || matchedPage?.pageUrl || '/',
        isError: n.isError ?? matchedPage?.parseStatus === 'FAILED',
        isWarning: n.isWarning,
        pageId: n.pageId ?? matchedPage?.pageId,
      }
    })
  }

  // Fallback: synthetic root + each page becomes a depth-1 child
  const rootHost = (() => {
    try {
      return new URL(detail?.targetUrl ?? pages[0].pageUrl).host
    } catch {
      return 'site'
    }
  })()
  const root: ReportNode = {
    id: 0,
    parent: null,
    name: `LANDING · ${rootHost}`,
    type: 'LANDING',
    status: '200',
    url: detail?.targetUrl ?? '/',
  }
  const children: ReportNode[] = pages.map((p) => {
    const isErr = p.parseStatus !== 'DONE'
    return {
      id: p.pageId,
      parent: 0,
      name: `${deriveType(p)} · ${urlPath(p.pageUrl)}`,
      type: deriveType(p),
      status: isErr ? '500' : '200',
      url: p.pageUrl,
      isError: isErr,
      pageId: p.pageId,
    }
  })
  return [root, ...children]
}

export default function QAResultPage() {
  const { jobId } = useParams()
  const reportId = jobId ?? null
  const navigate = useNavigate()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [selectedIssue, setSelectedIssue] = useState<Issue | null>(null)
  const [selectedNode, setSelectedNode] = useState<ReportNode | null>(null)
  const [selectedScenarioId, setSelectedScenarioId] = useState<number | null>(null)
  const [detail, setDetail] = useState<QaReportDetail | null>(null)
  const [pages, setPages] = useState<QaPage[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)

  useEffect(() => {
    if (!reportId) {
      setLoading(false)
      setFetchError('reportId가 없습니다.')
      return
    }
    let cancelled = false
    setLoading(true)
    setFetchError(null)
    Promise.all([qaApi.getReport(reportId), qaApi.getReportPages(reportId)])
      .then(([d, p]) => {
        if (cancelled) return
        setDetail(d)
        setPages(p.pages ?? [])
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setFetchError(e instanceof Error ? e.message : 'QA 리포트를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [reportId])

  const reportTree = useMemo(() => buildReportTree(detail, pages), [detail, pages])

  const errorCount = useMemo(() => reportTree.filter((n) => n.isError).length, [reportTree])
  const maxDepth = useMemo(() => {
    if (reportTree.length === 0) return 0
    const byId = new Map(reportTree.map((n) => [n.id, n]))
    let m = 0
    reportTree.forEach((n) => {
      let d = 0
      let cur: ReportNode | null = n
      while (cur && cur.parent != null) {
        d++
        cur = byId.get(cur.parent) ?? null
      }
      if (d > m) m = d
    })
    return m
  }, [reportTree])

  // ============ Three.js scene setup ============
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || reportTree.length === 0) return

    let disposed = false
    const w = canvas.clientWidth || 800
    const h = canvas.clientHeight || 600
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(55, w / h, 0.1, 1000)
    camera.position.set(0, 0, 440)
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
    renderer.setSize(w, h, false)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setClearColor(0x000000, 0)

    // ambient rings
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.06,
    })
    ;[90, 60, 35].forEach((r) => {
      const ring = new THREE.Mesh(new THREE.RingGeometry(r, r + 0.3, 128), ringMat.clone())
      ring.rotation.x = Math.PI / 2
      scene.add(ring)
    })

    // background particles
    const pGeo = new THREE.BufferGeometry()
    const pts: number[] = []
    for (let i = 0; i < 400; i++) {
      const r = 50 + Math.random() * 120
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
          opacity: 0.4,
        }),
      ),
    )
    scene.add(new THREE.AmbientLight(0xffffff, 0.8))

    // Build node map and place via BFS
    const nodeMap: Record<number, RNode> = {}
    reportTree.forEach((n) => {
      nodeMap[n.id] = { ...n, children: [] }
    })
    reportTree.forEach((n) => {
      if (n.parent != null && nodeMap[n.parent]) {
        nodeMap[n.parent].children.push(nodeMap[n.id])
      }
    })

    const placed: Record<number, THREE.Vector3> = {}
    const root = reportTree.find((n) => n.parent === null) ?? reportTree[0]
    if (!root) return
    placed[root.id] = new THREE.Vector3(0, 0, 0)
    const queue: RNode[] = [nodeMap[root.id]]
    const golden = Math.PI * (3 - Math.sqrt(5))
    let visitIndex = 0
    while (queue.length) {
      const cur = queue.shift()!
      const curPos = placed[cur.id]
      let depth = 0
      let cn: number | null = cur.parent
      while (cn != null) {
        depth++
        cn = nodeMap[cn].parent
      }
      const childCount = cur.children.length

      let dirBias: THREE.Vector3 | null = null
      if (cur.parent != null && placed[cur.parent]) {
        dirBias = curPos.clone().sub(placed[cur.parent]).normalize()
      }

      cur.children.forEach((child, i) => {
        const isFromRoot = cur.parent == null
        const radius = isFromRoot ? 130 + Math.random() * 15 : 70 + depth * 22 + Math.random() * 10

        let dir: THREE.Vector3
        if (dirBias) {
          const baseAng = Math.atan2(dirBias.x, dirBias.z)
          const spread = (i / Math.max(1, childCount - 1) - 0.5) * Math.PI * 0.9
          const ang = baseAng + spread + (Math.random() - 0.5) * 0.25
          const tilt = dirBias.y * 0.4 + (Math.random() - 0.5) * 0.8
          dir = new THREE.Vector3(
            Math.cos(tilt) * Math.sin(ang),
            Math.sin(tilt),
            Math.cos(tilt) * Math.cos(ang),
          )
        } else {
          const baseAngle = (visitIndex + i) * golden
          const tilt = (Math.random() - 0.5) * 1.2
          const azim = baseAngle + (i / Math.max(1, childCount)) * Math.PI * 0.6
          dir = new THREE.Vector3(
            Math.cos(tilt) * Math.sin(azim),
            Math.sin(tilt) * 0.7,
            Math.cos(tilt) * Math.cos(azim),
          )
        }
        visitIndex++
        placed[child.id] = curPos.clone().add(dir.multiplyScalar(radius))
        queue.push(child)
      })
    }

    // Build all node meshes + edges
    const nodes: SceneNodeRec[] = []
    reportTree.forEach((data) => {
      const isRoot = data.parent === null
      const palette = colorFor(data)
      const pos = placed[data.id]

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
        new THREE.RingGeometry(isRoot ? 21 : 13, isRoot ? 22 : 13.8, 64),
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
      group.add(label)

      scene.add(group)
      nodes.push({ group, sphere, ring, halo, label, data, curScale: 1 })

      if (data.parent != null) {
        const parentPos = placed[data.parent]
        const isErr = !!data.isError
        const lineMat = new THREE.LineBasicMaterial({
          color: isErr ? 0xff5577 : 0xa8d8ff,
          transparent: true,
          opacity: 1,
        })
        const lineGeo = new THREE.BufferGeometry().setFromPoints([parentPos, pos])
        const line = new THREE.Line(lineGeo, lineMat)
        scene.add(line)
      }
    })

    // ============ Interaction ============
    let rotX = 0.25
    let rotY = 0.6
    let targetRotX = 0.25
    let targetRotY = 0.6
    let isDragging = false
    let dragStart = { x: 0, y: 0 }
    let rotStart = { x: 0, y: 0 }
    let zoom = 440
    let targetZoom = 440
    const ZOOM_MIN = 160
    const ZOOM_MAX = 820

    const raycaster = new THREE.Raycaster()
    const mouse = new THREE.Vector2()
    let hoveredNode: SceneNodeRec | null = null

    let downPos: { x: number; y: number } | null = null
    const onMouseDown = (e: MouseEvent) => {
      isDragging = true
      dragStart = { x: e.clientX, y: e.clientY }
      rotStart = { x: targetRotX, y: targetRotY }
      downPos = { x: e.clientX, y: e.clientY }
    }
    const onMouseMove = (e: MouseEvent) => {
      if (isDragging) {
        targetRotY = rotStart.y + (e.clientX - dragStart.x) * 0.005
        targetRotX = rotStart.x + (e.clientY - dragStart.y) * 0.005
        targetRotX = Math.max(-1.3, Math.min(1.3, targetRotX))
        return
      }
      const rect = canvas.getBoundingClientRect()
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
      raycaster.setFromCamera(mouse, camera)
      const targets: THREE.Object3D[] = []
      nodes.forEach((n) => {
        targets.push(n.sphere)
        targets.push(n.label)
      })
      const hit = raycaster.intersectObjects(targets, false)
      const newHovered = hit.length
        ? nodes.find((x) => x.sphere === hit[0].object || x.label === hit[0].object) ?? null
        : null
      if (newHovered !== hoveredNode) {
        hoveredNode = newHovered
        canvas.style.cursor = newHovered ? 'pointer' : 'grab'
      }
    }
    const onMouseUp = (e: MouseEvent) => {
      isDragging = false
      if (downPos) {
        const dx = e.clientX - downPos.x
        const dy = e.clientY - downPos.y
        const moved = Math.hypot(dx, dy)
        if (moved < 5) {
          const rect = canvas.getBoundingClientRect()
          const inside =
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom
          if (inside) {
            mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
            mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
            raycaster.setFromCamera(mouse, camera)
            const targets: THREE.Object3D[] = []
            nodes.forEach((n) => {
              targets.push(n.sphere)
              targets.push(n.label)
            })
            const hit = raycaster.intersectObjects(targets, false)
            if (hit.length) {
              const picked = nodes.find(
                (x) => x.sphere === hit[0].object || x.label === hit[0].object,
              )
              if (picked) setSelectedNode(picked.data)
            }
          }
        }
      }
      downPos = null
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
      targetZoom = 440
      targetRotX = 0.25
      targetRotY = 0.6
    }
    const repPanel = canvas.parentElement
    const zinBtn = repPanel?.querySelector<HTMLButtonElement>('[data-rep-zoom="in"]')
    const zoutBtn = repPanel?.querySelector<HTMLButtonElement>('[data-rep-zoom="out"]')
    const zresetBtn = repPanel?.querySelector<HTMLButtonElement>('[data-rep-zoom="reset"]')
    zinBtn?.addEventListener('click', zoomIn)
    zoutBtn?.addEventListener('click', zoomOut)
    zresetBtn?.addEventListener('click', zoomReset)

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

    // ============ Animation loop ============
    let rafId = 0
    const animate = () => {
      if (disposed) return
      rafId = requestAnimationFrame(animate)
      rotX += (targetRotX - rotX) * 0.08
      rotY += (targetRotY - rotY) * 0.08
      if (!isDragging) targetRotY += 0.0008
      zoom += (targetZoom - zoom) * 0.12
      camera.position.z = zoom
      scene.rotation.x = rotX
      scene.rotation.y = rotY

      const now = Date.now()
      nodes.forEach((n) => {
        if (n.data.isError) {
          const pulse = 1 + Math.sin(now * 0.005) * 0.15
          n.halo.scale.setScalar(pulse)
        }
        n.ring.rotation.z += 0.004
        const target = n === hoveredNode ? 1.35 : 1
        n.curScale += (target - n.curScale) * 0.18
        n.group.scale.setScalar(n.curScale)
      })

      renderer.render(scene, camera)
    }
    animate()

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
      renderer.dispose()
    }
  }, [reportTree])

  const summaryHost = (() => {
    try {
      return detail ? new URL(detail.targetUrl).host : ''
    } catch {
      return detail?.targetUrl ?? ''
    }
  })()
  const successCount = detail?.successCount ?? 0
  const failedCount = detail?.failedCount ?? 0
  const scenarioCount = detail?.scenarioCount ?? 0
  const coveragePct =
    scenarioCount > 0 ? Math.round((successCount / scenarioCount) * 100) : 0
  const score = scenarioCount > 0 ? Math.round((successCount / scenarioCount) * 100) : 0
  const ringCircum = 276.5
  const ringOffset = ringCircum * (1 - score / 100)

  return (
    <div className="page-container max-w-[1620px] !pt-4 !pb-8">
      {loading ? (
        <Card padding="none" className="flex items-center justify-center gap-3.5 px-12 py-16">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[rgba(200,225,255,0.2)] border-t-accent" />
          <span className="font-mono text-sm font-medium tracking-wider text-ink-mute">
            QA 리포트를 불러오는 중...
          </span>
        </Card>
      ) : fetchError ? (
        <Card padding="none" className="flex flex-col items-center gap-3.5 px-8 py-16">
          <p className="text-xl font-bold text-status-err">불러오기 실패</p>
          <p className="text-sm font-medium text-ink-mute">{fetchError}</p>
        </Card>
      ) : (
      <div className="rep-wrap">
        {/* Summary card */}
        <Card padding="none" className="rep-summary">
          <div className="rep-summary-info">
            <div className="rep-head-title">
              {summaryHost || '—'} · 자율 QA 결과
            </div>
            <div className="rep-head-meta">
              {detail ? formatCreatedAt(detail.createdAt) : ''} · DURATION{' '}
              {detail ? formatDuration(detail.totalDuration) : '--:--'} · {reportTree.length} NODES ·
              DEPTH {maxDepth}
            </div>
            {detail?.summary && (
              <div className="rep-head-meta" style={{ marginTop: 4 }}>
                {detail.summary}
              </div>
            )}
          </div>

          <div className="rep-summary-stats">
            <div className="rep-stat-mini ok">
              <div className="k">성공</div>
              <div className="v">{successCount}</div>
            </div>
            <div className="rep-stat-mini warn">
              <div className="k">전체</div>
              <div className="v">{scenarioCount}</div>
            </div>
            <div className="rep-stat-mini err">
              <div className="k">실패</div>
              <div className="v">{failedCount}</div>
            </div>
            <div className="rep-stat-mini">
              <div className="k">커버리지</div>
              <div className="v">
                {coveragePct}
                <span className="unit">%</span>
              </div>
            </div>
          </div>

          <div className="rep-summary-score">
            <div className="score-ring">
              <svg viewBox="0 0 100 100">
                <circle className="ring-bg" cx="50" cy="50" r="44" />
                <circle
                  className="ring-fg"
                  cx="50"
                  cy="50"
                  r="44"
                  strokeDasharray={String(ringCircum)}
                  strokeDashoffset={String(ringOffset)}
                />
              </svg>
              <div className="score-center">
                <div className="score-num">{score}</div>
                <div className="score-lbl">품질</div>
              </div>
            </div>
            <Button type="button" className="rep-pdf-btn">
              PDF 내보내기
            </Button>
          </div>
        </Card>

        {/* Split layout */}
        <div className="rep-split">
          {/* Left: 3D graph */}
          <div className="rep-graph">
            <canvas ref={canvasRef} className="rep-canvas" />
            <div className="rep-graph-overlay">
              <div className="rep-graph-title">탐색 맵 · {reportTree.length}개 노드</div>
              <div className="rep-graph-hud">
                <div className="item">
                  <b>{maxDepth}</b>
                  <span className="lbl">깊이</span>
                </div>
                <div className="item">
                  <b>{reportTree.length}</b>
                  <span className="lbl">노드</span>
                </div>
                <div className="item">
                  <b className="err">{errorCount}</b>
                  <span className="lbl">실패</span>
                </div>
              </div>
              <div className="rep-graph-legend">
                <div className="lg ok">
                  <span className="lg-dot" />
                  성공
                </div>
                <div className="lg warn">
                  <span className="lg-dot" />
                  경고
                </div>
                <div className="lg err">
                  <span className="lg-dot" />
                  실패
                </div>
              </div>
              <div className="rep-graph-hint">드래그 회전 · 휠 확대/축소</div>
              <div className="rep-zoom-ctrl">
                <button type="button" className="rep-zoom-btn" data-rep-zoom="in" aria-label="확대">
                  +
                </button>
                <button
                  type="button"
                  className="rep-zoom-btn"
                  data-rep-zoom="reset"
                  aria-label="초기화"
                >
                  ⊙
                </button>
                <button
                  type="button"
                  className="rep-zoom-btn"
                  data-rep-zoom="out"
                  aria-label="축소"
                >
                  −
                </button>
              </div>
            </div>
          </div>

          {/* Right: issues list */}
          <Card padding="none" className="rep-issues">
            <div className="section-head">
              <div className="section-title">발견된 이슈</div>
              <div className="section-meta">심각도 순</div>
            </div>
            <div className="rep-issues-list">
              {ISSUES.map((issue) => (
                <button
                  type="button"
                  key={issue.code}
                  className="issue-row"
                  onClick={() => setSelectedIssue(issue)}
                >
                  <span className={`sev ${issue.severity}`} />
                  <span className="issue-code">{issue.code}</span>
                  <span className="issue-body">
                    <span className="t">{issue.title}</span>
                    <span className="d">{issue.desc.slice(0, 60).replace(/\n/g, ' ')}…</span>
                  </span>
                  <span className="issue-page">{issue.page}</span>
                  <span className="issue-arrow">›</span>
                </button>
              ))}
            </div>
          </Card>
        </div>
      </div>
      )}

      {selectedIssue && (
        <IssueDetailModal
          issue={selectedIssue}
          onClose={() => setSelectedIssue(null)}
          onNavigateHome={() => navigate('/main')}
        />
      )}

      {selectedNode && (
        <NodeDetailModal
          node={selectedNode}
          onClose={() => setSelectedNode(null)}
          onSelectScenario={(sc) => {
            setSelectedNode(null)
            setSelectedScenarioId(sc.scenarioId)
          }}
        />
      )}

      {selectedScenarioId != null && (
        <ScenarioDetailModal
          scenarioId={selectedScenarioId}
          onClose={() => setSelectedScenarioId(null)}
        />
      )}
    </div>
  )
}

interface IssueDetailModalProps {
  issue: Issue
  onClose: () => void
  onNavigateHome: () => void
}

function IssueDetailModal({ issue, onClose, onNavigateHome: _ }: IssueDetailModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="glass node-modal issue-modal" role="dialog" aria-modal>
        <div className="node-modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="im-code-line">
              <span className={`im-sev ${issue.severity}`} />
              <span className="im-code">{issue.code}</span>
              <span className="im-page">{issue.page}</span>
            </div>
            <div className="node-modal-title" style={{ marginTop: 6 }}>
              {issue.title}
            </div>
          </div>
          <button
            type="button"
            className="node-modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="rep-tags">
          {issue.tags.map((t) => (
            <span key={t} className="rep-tag">
              {t}
            </span>
          ))}
        </div>

        <div className="im-section">
          <div className="im-section-title">상세 설명</div>
          <div className="im-desc">{issue.desc}</div>
        </div>

        <div className="im-grid">
          <div className="im-panel">
            <div className="im-panel-title">발생 위치</div>
            <div className="im-stack">{issue.location}</div>
          </div>
          <div className="im-panel">
            <div className="im-panel-title">재현 단계</div>
            <div className="im-steps">
              {issue.steps.map((s, i) => (
                <div key={i} className="im-step">
                  <span className="num">{i + 1}.</span>
                  <span>{s}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="im-grid">
          <div className="im-panel">
            <div className="im-panel-title">기대 동작</div>
            <div className="im-expected">{issue.expected}</div>
          </div>
          <div className="im-panel">
            <div className="im-panel-title">실제 동작</div>
            <div className="im-actual">{issue.actual}</div>
          </div>
        </div>

        <div className="im-section">
          <div className="im-section-title">권장 조치</div>
          <div className="im-fixes">
            {issue.fixes.map((f, i) => (
              <div key={i} className="im-fix">
                {f}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

interface NodeDetailModalProps {
  node: ReportNode
  onClose: () => void
  onSelectScenario: (scenario: QaScenario) => void
}

function NodeDetailModal({ node, onClose, onSelectScenario }: NodeDetailModalProps) {
  const [scenarios, setScenarios] = useState<QaScenario[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (!node.pageId) {
      setScenarios([])
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    qaApi
      .getPageScenarios(node.pageId)
      .then((res) => {
        if (cancelled) return
        setScenarios(res.scenarios ?? [])
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '시나리오를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [node.pageId])

  const status: 'ok' | 'warn' | 'err' = node.isError ? 'err' : node.isWarning ? 'warn' : 'ok'
  const statusLabel = status === 'err' ? '실패' : status === 'warn' ? '경고' : '정상'

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="glass node-modal" role="dialog" aria-modal>
        <div className="node-modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="node-modal-url">{node.url}</div>
            <div className="node-modal-title">{node.name}</div>
          </div>
          <button
            type="button"
            className="node-modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        <div className="node-modal-tags">
          <span className="node-tag type">TYPE · {node.type}</span>
          <span className="node-tag">STATUS · {node.status}</span>
          <span className={`rep-tag rep-tag-${status}`}>● {statusLabel}</span>
        </div>

        <div className="node-modal-grid">
          <div className="node-modal-panel">
            <div className="node-mp-title">시나리오</div>
            {!node.pageId ? (
              <div className="node-err-empty">이 노드는 시나리오가 없습니다.</div>
            ) : loading ? (
              <div className="node-err-empty">불러오는 중...</div>
            ) : error ? (
              <div className="node-err-empty" style={{ color: 'var(--err)' }}>
                {error}
              </div>
            ) : !scenarios || scenarios.length === 0 ? (
              <div className="node-err-empty">이 페이지의 시나리오가 없습니다.</div>
            ) : (
              <div className="node-err-list">
                {scenarios.map((sc) => {
                  const isFail = sc.scenarioStatus === 'FAILED' || sc.failedStepCount > 0
                  return (
                    <button
                      type="button"
                      key={sc.scenarioId}
                      className="node-err-item"
                      onClick={() => onSelectScenario(sc)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        border: 'none',
                        cursor: 'pointer',
                        background: isFail
                          ? 'rgba(255, 134, 153, 0.06)'
                          : 'rgba(110, 231, 163, 0.06)',
                        boxShadow: isFail
                          ? 'inset 0 0 0 1px rgba(255, 134, 153, 0.15)'
                          : 'inset 0 0 0 1px rgba(110, 231, 163, 0.18)',
                      }}
                    >
                      <div
                        className="node-err-code"
                        style={{ color: isFail ? 'var(--err)' : '#6ee7a3' }}
                      >
                        {sc.scenarioStatus} · #{sc.scenarioId}
                      </div>
                      <div className="node-err-msg">{sc.scenarioName}</div>
                      <div
                        style={{
                          marginTop: 4,
                          fontSize: 12,
                          color: 'var(--ink-mute)',
                          fontFamily: 'var(--font-mono)',
                        }}
                      >
                        성공 {sc.successStepCount} · 실패 {sc.failedStepCount}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="node-modal-panel">
            <div className="node-mp-title">기본 정보</div>
            <div className="node-comp-list">
              <div className="node-comp">
                <b>URL</b>
                <span>{node.url}</span>
              </div>
              <div className="node-comp">
                <b>HTTP</b>
                <span>{node.status}</span>
              </div>
              <div className="node-comp">
                <b>TYPE</b>
                <span>{node.type}</span>
              </div>
              <div className="node-comp">
                <b>RESULT</b>
                <span>{statusLabel}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

interface ScenarioDetailModalProps {
  scenarioId: number
  onClose: () => void
}

function ScenarioDetailModal({ scenarioId, onClose }: ScenarioDetailModalProps) {
  const [data, setData] = useState<QaScenario | null>(null)
  const [steps, setSteps] = useState<QaStep[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [stepsLoading, setStepsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [stepsError, setStepsError] = useState<string | null>(null)
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedStepId) setSelectedStepId(null)
        else onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, selectedStepId])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setStepsLoading(true)
    setError(null)
    setStepsError(null)
    qaApi
      .getScenario(scenarioId)
      .then((res) => {
        if (cancelled) return
        setData(res)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : '시나리오 상세를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    qaApi
      .getScenarioSteps(scenarioId)
      .then((res) => {
        if (cancelled) return
        setSteps(res.steps ?? [])
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setStepsError(e instanceof Error ? e.message : 'step을 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setStepsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [scenarioId])

  const isFail =
    data?.scenarioStatus === 'FAILED' || (data?.failedStepCount ?? 0) > 0
  const sevClass = isFail ? 'err' : 'ok'

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="glass node-modal" role="dialog" aria-modal>
        <div className="node-modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="im-code-line">
              <span className={`im-sev ${isFail ? 'high' : 'low'}`} />
              <span className="im-code">SCN-{scenarioId}</span>
              {data?.scenarioStatus && (
                <span className={`rep-tag rep-tag-${sevClass}`}>{data.scenarioStatus}</span>
              )}
            </div>
            <div className="node-modal-title" style={{ marginTop: 6 }}>
              {data?.scenarioName ?? '시나리오 #' + scenarioId}
            </div>
          </div>
          <button
            type="button"
            className="node-modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        {loading ? (
          <div className="node-err-empty">불러오는 중...</div>
        ) : error ? (
          <div className="node-err-empty" style={{ color: 'var(--err)' }}>
            {error}
          </div>
        ) : data ? (
          <>
            <div className="im-section">
              <div className="im-section-title">요약</div>
              <div className="im-desc">{data.scenarioSummary || '—'}</div>
            </div>

            <div className="im-grid">
              <div className="im-panel">
                <div className="im-panel-title">실행 결과</div>
                <div className="node-comp-list">
                  <div className="node-comp">
                    <b>상태</b>
                    <span>{data.scenarioStatus}</span>
                  </div>
                  <div className="node-comp">
                    <b>성공 단계</b>
                    <span>{data.successStepCount}</span>
                  </div>
                  <div className="node-comp">
                    <b>실패 단계</b>
                    <span>{data.failedStepCount}</span>
                  </div>
                  <div className="node-comp">
                    <b>시작 시각</b>
                    <span>{formatCreatedAt(data.startedAt)}</span>
                  </div>
                </div>
              </div>
              <div className="im-panel">
                <div className="im-panel-title">녹화 영상</div>
                {data.scenarioVideoUrl ? (
                  <video
                    src={data.scenarioVideoUrl}
                    controls
                    style={{
                      width: '100%',
                      borderRadius: 12,
                      background: 'rgba(0,0,0,0.3)',
                    }}
                  />
                ) : (
                  <div className="node-err-empty">영상이 없습니다.</div>
                )}
              </div>
            </div>

            <div className="im-section">
              <div className="im-section-title">실행 step</div>
              {stepsLoading ? (
                <div className="node-err-empty">불러오는 중...</div>
              ) : stepsError ? (
                <div className="node-err-empty" style={{ color: 'var(--err)' }}>
                  {stepsError}
                </div>
              ) : !steps || steps.length === 0 ? (
                <div className="node-err-empty">기록된 step이 없습니다.</div>
              ) : (
                <div className="step-list">
                  {steps.map((s, i) => (
                    <button
                      type="button"
                      key={s.stepId}
                      className={`step-row ${
                        s.status === 'FAILED' ? 'fail' : s.status === 'SUCCESS' ? 'ok' : 'idle'
                      }`}
                      onClick={() => setSelectedStepId(s.stepId)}
                    >
                      <span className="step-row-idx">{String(i + 1).padStart(2, '0')}</span>
                      <span className="step-row-type">{s.stepType}</span>
                      <span className="step-row-name">{s.stepName}</span>
                      <span className="step-row-status">{s.status}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>

      {selectedStepId && (
        <StepDetailModal
          stepId={selectedStepId}
          onClose={() => setSelectedStepId(null)}
        />
      )}
    </div>
  )
}

interface StepDetailModalProps {
  stepId: string
  onClose: () => void
}

function StepDetailModal({ stepId, onClose }: StepDetailModalProps) {
  const [data, setData] = useState<QaStepDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    qaApi
      .getStep(stepId)
      .then((res) => {
        if (cancelled) return
        setData(res)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setError(e instanceof Error ? e.message : 'step 상세를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [stepId])

  const isFail = data?.status === 'FAILED'

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      style={{ zIndex: 250 }}
    >
      <div className="glass node-modal" role="dialog" aria-modal>
        <div className="node-modal-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="im-code-line">
              <span className={`im-sev ${isFail ? 'high' : 'low'}`} />
              <span className="im-code">{stepId}</span>
              {data?.status && (
                <span className={`rep-tag rep-tag-${isFail ? 'err' : 'ok'}`}>
                  {data.status}
                </span>
              )}
              {data?.stepType && <span className="node-tag">{data.stepType}</span>}
            </div>
            <div className="node-modal-title" style={{ marginTop: 6 }}>
              {data?.stepName ?? stepId}
            </div>
          </div>
          <button
            type="button"
            className="node-modal-close"
            onClick={onClose}
            aria-label="닫기"
          >
            ×
          </button>
        </div>

        {loading ? (
          <div className="node-err-empty">불러오는 중...</div>
        ) : error ? (
          <div className="node-err-empty" style={{ color: 'var(--err)' }}>
            {error}
          </div>
        ) : data ? (
          <>
            <div className="im-grid">
              <div className="im-panel">
                <div className="im-panel-title">기본 정보</div>
                <div className="node-comp-list">
                  <div className="node-comp">
                    <b>타입</b>
                    <span>{data.stepType}</span>
                  </div>
                  <div className="node-comp">
                    <b>상태</b>
                    <span>{data.status}</span>
                  </div>
                  <div className="node-comp">
                    <b>시작</b>
                    <span>{formatCreatedAt(data.startedAt)}</span>
                  </div>
                  <div className="node-comp">
                    <b>시나리오</b>
                    <span>#{data.scenarioId}</span>
                  </div>
                </div>
              </div>
              <div className="im-panel">
                <div className="im-panel-title">스크린샷</div>
                {data.imageUrl ? (
                  <img
                    src={data.imageUrl}
                    alt={data.stepName}
                    style={{
                      width: '100%',
                      borderRadius: 12,
                      background: 'rgba(0,0,0,0.3)',
                    }}
                  />
                ) : (
                  <div className="node-err-empty">스크린샷이 없습니다.</div>
                )}
              </div>
            </div>

            {data.log && (
              <div className="im-section">
                <div className="im-section-title">로그</div>
                <div
                  className="im-stack"
                  style={{
                    color: isFail ? 'var(--err)' : 'var(--ink-soft)',
                  }}
                >
                  {data.log}
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
