import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import * as THREE from 'three'
import axios from 'axios'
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
  const navigate = useNavigate()
  const reportId = jobId ?? null
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [selectedNode, setSelectedNode] = useState<ReportNode | null>(null)
  const [selectedScenarioId, setSelectedScenarioId] = useState<number | null>(null)
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  const [detail, setDetail] = useState<QaReportDetail | null>(null)
  const [pages, setPages] = useState<QaPage[]>([])
  const [scenariosByPage, setScenariosByPage] = useState<Record<number, QaScenario[]>>({})
  const [activeScenario, setActiveScenario] = useState<{ pageId: number; scenario: QaScenario } | null>(null)
  const [activeSteps, setActiveSteps] = useState<QaStep[] | null>(null)
  const [stepsLoading, setStepsLoading] = useState(false)
  const [stepsError, setStepsError] = useState<string | null>(null)
  const [expandedPages, setExpandedPages] = useState<Set<number>>(() => new Set())
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState<string | null>(null)

  useEffect(() => {
    console.log('[QAResult] useEffect mount, reportId =', reportId)
    if (!reportId) {
      console.warn('[QAResult] reportId is null/undefined → redirecting to /main')
      navigate('/main', { replace: true })
      return
    }
    let cancelled = false
    setLoading(true)
    setFetchError(null)
    console.log('[QAResult] fetching getReport + getReportPages for', reportId)
    Promise.all([qaApi.getReport(reportId), qaApi.getReportPages(reportId)])
      .then(async ([d, p]) => {
        console.log('[QAResult] getReport result =', d)
        console.log('[QAResult] getReportPages result =', p)
        if (cancelled) {
          console.log('[QAResult] cancelled after report+pages')
          return
        }
        setDetail(d)
        const pageList = p.pages ?? []
        console.log('[QAResult] pageList count =', pageList.length, pageList)
        setPages(pageList)
        // Fetch scenarios for each page in parallel
        console.log('[QAResult] fetching getPageScenarios for', pageList.map((p) => p.pageId))
        const results = await Promise.allSettled(
          pageList.map((page) => qaApi.getPageScenarios(page.pageId)),
        )
        console.log('[QAResult] getPageScenarios results =', results)
        if (cancelled) {
          console.log('[QAResult] cancelled after scenarios')
          return
        }
        const byPage: Record<number, QaScenario[]> = {}
        results.forEach((res, i) => {
          if (res.status === 'fulfilled') {
            byPage[pageList[i].pageId] = res.value.scenarios ?? []
          } else {
            console.warn('[QAResult] scenario fetch rejected for pageId', pageList[i].pageId, res.reason)
            byPage[pageList[i].pageId] = []
          }
        })
        console.log('[QAResult] scenariosByPage =', byPage)
        setScenariosByPage(byPage)
        // Expand first page by default + auto-pick first failing scenario
        if (pageList.length > 0) {
          setExpandedPages(new Set([pageList[0].pageId]))
          for (const page of pageList) {
            const scenarios = byPage[page.pageId] ?? []
            const firstFail = scenarios.find((s) => s.scenarioStatus === 'FAILED')
            if (firstFail) {
              console.log('[QAResult] auto-pick failed scenario', firstFail.scenarioId, 'pageId', page.pageId)
              setActiveScenario({ pageId: page.pageId, scenario: firstFail })
              setExpandedPages((prev) => new Set([...prev, page.pageId]))
              return
            }
          }
          const firstScenario = byPage[pageList[0].pageId]?.[0]
          if (firstScenario) {
            console.log('[QAResult] auto-pick first scenario', firstScenario.scenarioId, 'pageId', pageList[0].pageId)
            setActiveScenario({ pageId: pageList[0].pageId, scenario: firstScenario })
          } else {
            console.warn('[QAResult] no scenarios on first page', pageList[0].pageId)
          }
        } else {
          console.warn('[QAResult] pageList is empty — nothing to render')
        }
      })
      .catch((e: unknown) => {
        console.error('[QAResult] fetch failed', e)
        if (cancelled) return
        // 존재하지 않거나 권한 없는 리포트면 메인으로 돌려보낸다 (직접 URL 입력 차단).
        if (axios.isAxiosError(e)) {
          const status = e.response?.status
          console.error('[QAResult] axios error status =', status, 'data =', e.response?.data)
          if (status === 404 || status === 403 || status === 401) {
            console.warn('[QAResult] permission/not-found → redirecting to /main')
            navigate('/main', { replace: true })
            return
          }
        }
        setFetchError(e instanceof Error ? e.message : 'QA 리포트를 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) {
          console.log('[QAResult] finally — loading = false')
          setLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [reportId, navigate])

  // 활성 시나리오가 바뀌면 해당 시나리오의 step 목록을 가져온다.
  useEffect(() => {
    console.log('[QAResult] activeScenario changed →', activeScenario)
    if (!activeScenario) {
      setActiveSteps(null)
      setStepsError(null)
      setStepsLoading(false)
      return
    }
    let cancelled = false
    setStepsLoading(true)
    setStepsError(null)
    setActiveSteps(null)
    console.log('[QAResult] fetching getScenarioSteps for scenarioId', activeScenario.scenario.scenarioId)
    qaApi
      .getScenarioSteps(activeScenario.scenario.scenarioId)
      .then((res) => {
        console.log('[QAResult] getScenarioSteps result =', res)
        if (cancelled) return
        setActiveSteps(res.steps ?? [])
      })
      .catch((e: unknown) => {
        console.error('[QAResult] getScenarioSteps failed', e)
        if (cancelled) return
        setStepsError(e instanceof Error ? e.message : 'step을 불러오지 못했습니다.')
      })
      .finally(() => {
        if (!cancelled) setStepsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeScenario])

  const reportTree = useMemo(() => buildReportTree(detail, pages), [detail, pages])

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

  return (
    <div className="page-container max-w-[1920px] !pt-4 !pb-8">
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
      <ReportLayout
        host={summaryHost}
        detail={detail}
        pages={pages}
        scenariosByPage={scenariosByPage}
        activeScenario={activeScenario}
        activeSteps={activeSteps}
        stepsLoading={stepsLoading}
        stepsError={stepsError}
        expandedPages={expandedPages}
        successCount={successCount}
        failedCount={failedCount}
        scenarioCount={scenarioCount}
        coveragePct={coveragePct}
        onTogglePage={(pid) =>
          setExpandedPages((prev) => {
            const next = new Set(prev)
            if (next.has(pid)) next.delete(pid)
            else next.add(pid)
            return next
          })
        }
        onSelectScenario={(pid, sc) => setActiveScenario({ pageId: pid, scenario: sc })}
        onSelectStep={(stepId) => setSelectedStepId(stepId)}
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

      {selectedStepId && (
        <StepDetailModal
          stepId={selectedStepId}
          onClose={() => setSelectedStepId(null)}
        />
      )}
    </div>
  )
}

interface ReportLayoutProps {
  host: string
  detail: QaReportDetail | null
  pages: QaPage[]
  scenariosByPage: Record<number, QaScenario[]>
  activeScenario: { pageId: number; scenario: QaScenario } | null
  activeSteps: QaStep[] | null
  stepsLoading: boolean
  stepsError: string | null
  expandedPages: Set<number>
  successCount: number
  failedCount: number
  scenarioCount: number
  coveragePct: number
  onTogglePage: (pageId: number) => void
  onSelectScenario: (pageId: number, sc: QaScenario) => void
  onSelectStep: (stepId: string) => void
}

function ReportLayout({
  host,
  detail,
  pages,
  scenariosByPage,
  activeScenario,
  activeSteps,
  stepsLoading,
  stepsError,
  expandedPages,
  successCount,
  failedCount,
  scenarioCount,
  coveragePct,
  onTogglePage,
  onSelectScenario,
  onSelectStep,
}: ReportLayoutProps) {
  // Donut math (pass / fail / remainder-as-warn)
  const radius = 48
  const circ = 2 * Math.PI * radius
  const passLen = scenarioCount > 0 ? (successCount / scenarioCount) * circ : 0
  const failLen = scenarioCount > 0 ? (failedCount / scenarioCount) * circ : 0
  const warnLen = Math.max(0, circ - passLen - failLen)

  const totalPages = pages.length
  const formatTime = (iso: string) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  }
  const statusOf = (sc: QaScenario): 'pass' | 'warn' | 'err' => {
    if (sc.scenarioStatus === 'FAILED') return 'err'
    if (sc.failedStepCount > 0) return 'warn'
    return 'pass'
  }
  const pageStatus = (sList: QaScenario[]): 'pass' | 'warn' | 'err' => {
    if (sList.some((s) => s.scenarioStatus === 'FAILED')) return 'err'
    if (sList.some((s) => s.failedStepCount > 0)) return 'warn'
    return 'pass'
  }

  const activePageId = activeScenario?.pageId ?? null
  const activeId = activeScenario?.scenario.scenarioId ?? null
  const activeSc = activeScenario?.scenario ?? null
  const activeStatus = activeSc ? statusOf(activeSc) : null

  const detailUrl = (() => {
    if (!activeScenario) return host
    const page = pages.find((p) => p.pageId === activeScenario.pageId)
    return page?.pageUrl || host
  })()

  return (
    <div className="rep-wrap">
      <div className="rep-split">
        <div className="rep-left">
          {/* Overview card: title + metrics + donut */}
          <div className="glass rep-overview">
            <div className="rep-overview-body">
              <div className="rep-overview-left">
                <div className="rep-overview-info">
                  <div className="rep-overview-title-row">
                    <div className="rep-overview-title">
                      {host || '—'} · 자율 QA 결과
                    </div>
                    <Button type="button" className="rep-pdf-btn-inline">
                      PDF 내보내기
                    </Button>
                  </div>
                  <div className="rep-overview-meta">
                    {detail ? formatCreatedAt(detail.createdAt) : ''} · DURATION{' '}
                    {detail ? formatDuration(detail.totalDuration / 1000) : '--:--'}
                  </div>
                </div>

                <div className="rep-metric-grid">
                  <div className="rep-metric">
                    <div className="k">총 시나리오</div>
                    <div className="v">{scenarioCount}</div>
                  </div>
                  <div className="rep-metric">
                    <div className="k">소요 시간</div>
                    <div className="v">
                      {detail ? formatDuration(detail.totalDuration / 1000) : '--:--'}
                    </div>
                  </div>
                  <div className="rep-metric">
                    <div className="k">성공</div>
                    <div className="v ok">{successCount}</div>
                  </div>
                  <div className="rep-metric">
                    <div className="k">실패</div>
                    <div className="v err">{failedCount}</div>
                  </div>
                </div>
              </div>

              <div className="rep-overview-right">
                <div className="rep-donut-wrap">
                  <svg className="rep-donut" viewBox="0 0 120 120">
                    <circle className="rep-donut-track" cx="60" cy="60" r={radius} />
                    <circle
                      className="rep-donut-seg pass"
                      cx="60"
                      cy="60"
                      r={radius}
                      strokeDasharray={`${passLen} ${circ}`}
                      strokeDashoffset="0"
                    />
                    <circle
                      className="rep-donut-seg warn"
                      cx="60"
                      cy="60"
                      r={radius}
                      strokeDasharray={`${warnLen} ${circ}`}
                      strokeDashoffset={`${-passLen}`}
                    />
                    <circle
                      className="rep-donut-seg fail"
                      cx="60"
                      cy="60"
                      r={radius}
                      strokeDasharray={`${failLen} ${circ}`}
                      strokeDashoffset={`${-(passLen + warnLen)}`}
                    />
                  </svg>
                  <div className="rep-donut-center">
                    <div className="rep-donut-value">{coveragePct}</div>
                    <div className="rep-donut-label">품질 점수</div>
                  </div>
                </div>

                <div className="rep-donut-legend">
                  <div className="dl">
                    <span className="d-dot ok" />
                    성공{' '}
                    <b>
                      {scenarioCount > 0
                        ? Math.round((successCount / scenarioCount) * 100)
                        : 0}
                      %
                    </b>
                  </div>
                  <div className="dl">
                    <span className="d-dot warn" />
                    경고{' '}
                    <b>
                      {scenarioCount > 0
                        ? Math.max(
                            0,
                            100 -
                              Math.round((successCount / scenarioCount) * 100) -
                              Math.round((failedCount / scenarioCount) * 100),
                          )
                        : 0}
                      %
                    </b>
                  </div>
                  <div className="dl">
                    <span className="d-dot err" />
                    실패{' '}
                    <b>
                      {scenarioCount > 0
                        ? Math.round((failedCount / scenarioCount) * 100)
                        : 0}
                      %
                    </b>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Scenario results — grouped by page */}
          <div className="glass rep-table-card">
            <div className="section-head">
              <div className="section-title">시나리오 결과</div>
              <div className="section-meta">
                {scenarioCount}개 시나리오 · {totalPages}개 페이지
              </div>
            </div>

            <div className="rep-table-wrap">
              <div className="rep-page-list">
                {pages.map((page) => {
                  const list = scenariosByPage[page.pageId] ?? []
                  const okN = list.filter((s) => statusOf(s) === 'pass').length
                  const warnN = list.filter((s) => statusOf(s) === 'warn').length
                  const errN = list.filter((s) => statusOf(s) === 'err').length
                  const status = pageStatus(list)
                  const expanded = expandedPages.has(page.pageId)
                  return (
                    <div
                      key={page.pageId}
                      className={['rep-page-group', expanded ? 'expanded' : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <button
                        type="button"
                        className="rep-page-head"
                        onClick={() => onTogglePage(page.pageId)}
                      >
                        <div className={`rep-page-status ${status}`} />
                        <div className="rep-page-info">
                          <div className="rep-page-name">
                            {urlPath(page.pageUrl)}
                          </div>
                          <div className="rep-page-url">{page.pageUrl}</div>
                        </div>
                        <div className="rep-page-summary">
                          {okN > 0 && (
                            <span className="rep-page-stat ok">✓ {okN}</span>
                          )}
                          {warnN > 0 && (
                            <span className="rep-page-stat warn">⚠ {warnN}</span>
                          )}
                          {errN > 0 && (
                            <span className="rep-page-stat err">✗ {errN}</span>
                          )}
                        </div>
                        <div className="rep-page-chev" aria-hidden>
                          ⌄
                        </div>
                      </button>
                      <div className="rep-step-wrap">
                        <div className="rep-step-list">
                          {list.length === 0 ? (
                            <div
                              className="rep-step-row"
                              style={{
                                opacity: 0.6,
                                fontSize: 12,
                                color: 'rgba(200, 220, 245, 0.6)',
                                cursor: 'default',
                              }}
                            >
                              시나리오 없음
                            </div>
                          ) : (
                            list.map((sc, i) => {
                              const st = statusOf(sc)
                              const rowCls =
                                st === 'pass'
                                  ? 'row-success'
                                  : st === 'warn'
                                    ? 'row-warn'
                                    : 'row-fail'
                              const isActive =
                                activePageId === page.pageId &&
                                activeId === sc.scenarioId
                              return (
                                <div
                                  key={sc.scenarioId}
                                  className={[
                                    'rep-step-row',
                                    rowCls,
                                    isActive ? 'active' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                  onClick={() => onSelectScenario(page.pageId, sc)}
                                  role="button"
                                  tabIndex={0}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.preventDefault()
                                      onSelectScenario(page.pageId, sc)
                                    }
                                  }}
                                >
                                  <div className={`rep-step-status ${st}`} />
                                  <div className="rep-step-num">{pad2(i + 1)}</div>
                                  <div className="rep-step-info">
                                    <div className="rep-step-action">
                                      {sc.scenarioName}
                                    </div>
                                    <div className="rep-step-time">
                                      {formatTime(sc.startedAt)}
                                    </div>
                                  </div>
                                  <span
                                    className={[
                                      'status-pill',
                                      st === 'pass' ? 'ok' : st,
                                    ].join(' ')}
                                  >
                                    {st === 'pass'
                                      ? '성공'
                                      : st === 'warn'
                                        ? '경고'
                                        : '실패'}
                                  </span>
                                </div>
                              )
                            })
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: error / detail card */}
        <div className="rep-right">
          <div className="glass rep-detail-card">
            <div className="section-head">
              <div className="section-title">시나리오 상세</div>
              <div className="section-meta">
                {activeSc
                  ? `시나리오 #${pad2(activeSc.scenarioId)}`
                  : '항목을 선택하세요'}
              </div>
            </div>

            {/* Mock browser screenshot */}
            <div className="rep-screenshot">
              <div className="rep-ss-bar">
                <div className="rep-ss-dot r" />
                <div className="rep-ss-dot y" />
                <div className="rep-ss-dot g" />
                <div className="rep-ss-url">{detailUrl}</div>
              </div>
              <div className="rep-ss-body">
                {activeStatus === 'err' ? (
                  <div className="rep-ss-error-banner">
                    <div className="rep-ss-err-icon">⚠</div>
                    <div className="rep-ss-err-text">
                      <div className="rep-ss-err-title">시나리오 실행 실패</div>
                      <div className="rep-ss-err-msg">
                        {activeSc?.scenarioSummary || '실패한 단계를 확인하세요'}
                      </div>
                    </div>
                  </div>
                ) : activeStatus === 'warn' ? (
                  <div
                    className="rep-ss-error-banner"
                    style={{
                      background: 'rgba(251,191,36,0.1)',
                      boxShadow: 'inset 0 0 0 1.5px rgba(251,191,36,0.4)',
                    }}
                  >
                    <div
                      className="rep-ss-err-icon"
                      style={{
                        background: 'rgba(251,191,36,0.2)',
                        color: '#fcd34d',
                      }}
                    >
                      ⚠
                    </div>
                    <div className="rep-ss-err-text">
                      <div className="rep-ss-err-title">일부 단계 경고</div>
                      <div className="rep-ss-err-msg">
                        {activeSc?.scenarioSummary || '실행은 완료되었지만 경고가 있습니다'}
                      </div>
                    </div>
                  </div>
                ) : activeStatus === 'pass' ? (
                  <div className="rep-ss-ok-banner" style={{ display: 'flex' }}>
                    <div className="rep-ss-ok-icon">✓</div>
                    <div className="rep-ss-err-text">
                      <div className="rep-ss-err-title">시나리오 성공</div>
                      <div className="rep-ss-err-msg">
                        {activeSc?.scenarioSummary || '모든 단계가 정상 통과했습니다'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 13,
                      color: 'rgba(200, 220, 245, 0.55)',
                      textAlign: 'center',
                      padding: '20px 0',
                    }}
                  >
                    좌측 시나리오를 선택하면 상세가 표시됩니다
                  </div>
                )}
              </div>
            </div>

            {activeSc && (
              <>
                <div className="rep-section-label">
                  {activeStatus === 'err'
                    ? '실패 사유'
                    : activeStatus === 'warn'
                      ? '경고 사유'
                      : '실행 요약'}
                </div>
                <div className="rep-err-list">
                  <div
                    className="rep-err-item"
                    style={
                      activeStatus === 'pass'
                        ? {
                            background: 'rgba(74,222,128,0.05)',
                            boxShadow: 'inset 0 0 0 1px rgba(74,222,128,0.2)',
                          }
                        : activeStatus === 'warn'
                          ? {
                              background: 'rgba(251,191,36,0.05)',
                              boxShadow: 'inset 0 0 0 1px rgba(251,191,36,0.2)',
                            }
                          : undefined
                    }
                  >
                    <span
                      className="rep-err-bullet"
                      style={
                        activeStatus === 'pass'
                          ? { color: '#4ade80' }
                          : activeStatus === 'warn'
                            ? { color: '#fbbf24' }
                            : undefined
                      }
                    >
                      ●
                    </span>
                    <span>
                      성공 단계 {activeSc.successStepCount}개 / 실패 단계{' '}
                      {activeSc.failedStepCount}개
                    </span>
                  </div>
                  {activeSc.scenarioSummary && (
                    <div
                      className="rep-err-item"
                      style={
                        activeStatus === 'pass'
                          ? {
                              background: 'rgba(74,222,128,0.05)',
                              boxShadow: 'inset 0 0 0 1px rgba(74,222,128,0.2)',
                            }
                          : activeStatus === 'warn'
                            ? {
                                background: 'rgba(251,191,36,0.05)',
                                boxShadow: 'inset 0 0 0 1px rgba(251,191,36,0.2)',
                              }
                            : undefined
                      }
                    >
                      <span
                        className="rep-err-bullet"
                        style={
                          activeStatus === 'pass'
                            ? { color: '#4ade80' }
                            : activeStatus === 'warn'
                              ? { color: '#fbbf24' }
                              : undefined
                        }
                      >
                        ●
                      </span>
                      <span>{activeSc.scenarioSummary}</span>
                    </div>
                  )}
                </div>

                <div className="rep-section-label">실행 step</div>
                {stepsLoading ? (
                  <div className="node-err-empty">불러오는 중...</div>
                ) : stepsError ? (
                  <div className="node-err-empty" style={{ color: 'var(--err)' }}>
                    {stepsError}
                  </div>
                ) : !activeSteps || activeSteps.length === 0 ? (
                  <div className="node-err-empty">기록된 step이 없습니다.</div>
                ) : (
                  <div className="step-list">
                    {activeSteps.map((s, i) => (
                      <button
                        type="button"
                        key={s.stepId}
                        className={`step-row ${
                          s.status === 'FAILED'
                            ? 'fail'
                            : s.status === 'SUCCESS'
                              ? 'ok'
                              : 'idle'
                        }`}
                        onClick={() => onSelectStep(s.stepId)}
                      >
                        <span className="step-row-idx">{pad2(i + 1)}</span>
                        <span className="step-row-type">{s.stepType}</span>
                        <span className="step-row-name">{s.stepName}</span>
                        <span className="step-row-status">{s.status}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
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
