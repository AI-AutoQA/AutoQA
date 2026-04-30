import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import * as THREE from 'three'
import Badge from '@/components/common/Badge'
import Button from '@/components/common/Button'
import Card from '@/components/common/Card'

const depthLegend = [
  { label: '루트', className: 'analysis-depth-root' },
  { label: '1단계', className: 'analysis-depth-1' },
  { label: '2단계', className: 'analysis-depth-2' },
  { label: '3단계', className: 'analysis-depth-3' },
  { label: '4단계+', className: 'analysis-depth-4' },
]

interface PageType {
  name: string
  type: string
  status: string
  url: string
  isError?: boolean
}

const PAGE_TYPES: PageType[] = [
  { name: 'LANDING · 메인페이지', type: 'LANDING', status: '200', url: '/' },
  { name: 'LOGIN · 로그인 페이지', type: 'AUTH', status: '200', url: '/login' },
  { name: 'SEARCH · 검색 페이지', type: 'SEARCH', status: '200', url: '/search' },
  { name: 'PRODUCT · 상품 상세', type: 'PRODUCT', status: '200', url: '/product/1024' },
  { name: 'CART · 장바구니', type: 'CART', status: '200', url: '/cart' },
  {
    name: 'CHECKOUT · 결제 페이지',
    type: 'PAYMENT',
    status: '500',
    url: '/checkout',
    isError: true,
  },
  { name: 'PROFILE · 마이페이지', type: 'USER', status: '200', url: '/profile' },
  { name: 'CATEGORY · 카테고리', type: 'LIST', status: '200', url: '/category/tech' },
  { name: 'REVIEW · 리뷰 페이지', type: 'CONTENT', status: '200', url: '/reviews' },
  { name: 'SUPPORT · 고객지원', type: 'SUPPORT', status: '200', url: '/support' },
  { name: 'EVENT · 이벤트', type: 'PROMO', status: '200', url: '/event/summer' },
  { name: 'POLICY · 약관', type: 'STATIC', status: '200', url: '/policy/terms' },
]

const DEPTH_COLORS = [
  { hex: 0xffffff, css: '#ffffff' },
  { hex: 0x99ddff, css: '#99ddff' },
  { hex: 0xc4a8ff, css: '#c4a8ff' },
  { hex: 0xff9ec7, css: '#ff9ec7' },
  { hex: 0x7eeed8, css: '#7eeed8' },
  { hex: 0xfdba74, css: '#fdba74' },
]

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
  time: string
}

const INITIAL_STEPS: InitialStep[] = [
  { label: '타겟 연결 검증', status: 'done', time: '00:02' },
  { label: 'DOM 트리 스캔', status: 'done', time: '00:08' },
  { label: '페이지 구조 분석', status: 'active', time: '...' },
  { label: '상호작용 요소 식별', status: 'pending', time: '—' },
  { label: '시나리오 합성', status: 'pending', time: '—' },
  { label: '검증 및 준비', status: 'pending', time: '—' },
]

interface LogLine {
  time: string
  tone: 'info' | 'ok' | 'warn' | 'normal'
  text: string
}

const INITIAL_LOGS: LogLine[] = [
  { time: '00:00.12', tone: 'info', text: 'AUTOQA-SYNTH INIT · connecting to target' },
  { time: '00:00.84', tone: 'ok', text: 'HTTP 200 · content-length 48,211' },
  { time: '00:01.02', tone: 'normal', text: 'parsing DOM tree · 2,847 nodes' },
  { time: '00:02.33', tone: 'normal', text: 'classifying page archetype → "portal"' },
]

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

export default function AnalysisPage() {
  const navigate = useNavigate()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const [percent, setPercent] = useState(0)
  const [maxDepth, setMaxDepth] = useState(1)
  const [nodeCount, setNodeCount] = useState(0)
  const [steps, setSteps] = useState<InitialStep[]>(INITIAL_STEPS)
  const [logs, setLogs] = useState<LogLine[]>(INITIAL_LOGS)
  const [eta, setEta] = useState('합성 중')
  const [scenarioReady, setScenarioReady] = useState(false)
  const [selectedNode, setSelectedNode] = useState<SelectedNodeInfo | null>(null)
  const logScrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return

    let disposed = false
    const startTime = Date.now()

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
      const palette = DEPTH_COLORS[Math.min(depth, DEPTH_COLORS.length - 1)]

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
          color: isErr ? 0xff5577 : 0xa8d8ff,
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

      // Side effects: log + HUD updates
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(2).padStart(5, '0')
      setLogs((prev) => [
        ...prev,
        {
          time: `00:${elapsed}`,
          tone: isErr ? 'warn' : isRoot ? 'info' : 'normal',
          text: `${isErr ? '⚠ ' : '✓ '}analyzing ${data.url} · type=${data.type}`,
        },
      ])
      let m = 0
      nodes.forEach((nn) => {
        const d = getDepth(nn)
        if (d > m) m = d
      })
      setNodeCount(nodes.length)
      setMaxDepth(Math.min(4, Math.max(m, 1)))
      setPercent(Math.min(100, Math.round((nodes.length / PAGE_TYPES.length) * 100)))

      return node
    }

    const spawnChild = () => {
      if (nodes.length >= PAGE_TYPES.length) return
      const candidates = nodes.filter((n) => n.children.length < 3)
      candidates.sort((a, b) => {
        const aScore = a.children.length * 2 + getDepth(a)
        const bScore = b.children.length * 2 + getDepth(b)
        return aScore - bScore
      })
      const pickFrom = candidates.slice(0, Math.max(1, Math.ceil(candidates.length / 2)))
      const parent = pickFrom[Math.floor(Math.random() * pickFrom.length)]
      const data = PAGE_TYPES[nodes.length]

      const isFromRoot = !parent.parent
      const depth = getDepth(parent) + 1
      const r = isFromRoot ? 105 : 55 + depth * 10

      let dirBias: THREE.Vector3 | null = null
      if (parent.parent) {
        dirBias = parent.group.position.clone().sub(parent.parent.group.position).normalize()
      }

      let bestPos: THREE.Vector3 | null = null
      let bestMinDist = -Infinity
      for (let attempt = 0; attempt < 12; attempt++) {
        let dir: THREE.Vector3
        if (dirBias) {
          const baseAng = Math.atan2(dirBias.x, dirBias.z)
          const ang = baseAng + (Math.random() - 0.5) * Math.PI * 0.7
          const tilt = dirBias.y * 0.5 + (Math.random() - 0.5) * 0.9
          dir = new THREE.Vector3(
            Math.cos(tilt) * Math.sin(ang),
            Math.sin(tilt),
            Math.cos(tilt) * Math.cos(ang),
          )
        } else {
          const ang = Math.random() * Math.PI * 2
          const tilt = (Math.random() - 0.5) * 1.4
          dir = new THREE.Vector3(
            Math.cos(tilt) * Math.sin(ang),
            Math.sin(tilt),
            Math.cos(tilt) * Math.cos(ang),
          )
        }
        const candPos = parent.group.position.clone().add(dir.multiplyScalar(r))
        let minDist = Infinity
        nodes.forEach((nn) => {
          const d = nn.group.position.distanceTo(candPos)
          if (d < minDist) minDist = d
        })
        if (minDist > bestMinDist) {
          bestMinDist = minDist
          bestPos = candPos
        }
      }
      if (bestPos) addNode(parent, data, bestPos)
    }

    // Seed root
    addNode(null, PAGE_TYPES[0], new THREE.Vector3(0, 0, 0))

    // ---------- Step pipeline ----------
    const updateStepsAt = (stageIdx: number) => {
      setSteps((prev) =>
        prev.map((s, i) => ({
          ...s,
          status: i < stageIdx ? 'done' : i === stageIdx ? 'active' : 'pending',
        })),
      )
    }
    updateStepsAt(2)

    let spawnCount = 0
    const spawnTimer = window.setInterval(() => {
      if (nodes.length >= PAGE_TYPES.length) {
        window.clearInterval(spawnTimer)
        // mark all done, enable next button
        setSteps((prev) => prev.map((s) => ({ ...s, status: 'done' as const })))
        setEta('완료')
        setPercent(100)
        setScenarioReady(true)
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(2).padStart(5, '0')
        setLogs((prev) => [
          ...prev,
          {
            time: `00:${elapsed}`,
            tone: 'ok',
            text: `✓ 분석 완료 · ${nodes.length}개 페이지 · 12개 시나리오 준비됨`,
          },
        ])
        return
      }
      spawnChild()
      spawnCount++
      if (spawnCount === 3) updateStepsAt(3)
      else if (spawnCount === 6) updateStepsAt(4)
      else if (spawnCount === 9) updateStepsAt(5)
    }, 1100)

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
      // hover detection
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
      const targets: THREE.Object3D[] = []
      nodes.forEach((n) => {
        targets.push(n.sphere)
        targets.push(n.label)
      })
      const hit = raycaster.intersectObjects(targets, false)
      if (hit.length) {
        const n = nodes.find(
          (x) => x.sphere === hit[0].object || x.label === hit[0].object,
        )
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
      window.clearInterval(spawnTimer)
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
  }, [])

  // Auto-scroll log to bottom on new entries
  useEffect(() => {
    const el = logScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [logs])

  return (
    <div className="page-container max-w-[1620px] !pt-4 !pb-8">
      <div className="analysis-grid">
        <section
          className="analysis-stage"
          aria-label="페이지 맵 분석 그래프"
          ref={containerRef}
        >
          <canvas ref={canvasRef} className="analysis-canvas" />

          <div className="analysis-stage-title">시나리오 합성 · 페이지 매핑 중</div>

          <div className="analysis-depth-legend">
            {depthLegend.map(({ label, className }) => (
              <span key={label} className={['analysis-depth-item', className].join(' ')}>
                <i />
                {label}
              </span>
            ))}
          </div>

          <div className="analysis-hud">
            <strong>{percent}%</strong>
            <span>진행률</span>
            <span>
              깊이 · <b>{maxDepth}</b> / 4
            </span>
            <span>
              페이지 · <b>{nodeCount}</b>
            </span>
          </div>

          <div className="analysis-zoom" aria-label="그래프 확대 축소">
            <button type="button" data-zoom="in" aria-label="확대">
              +
            </button>
            <button type="button" data-zoom="reset" aria-label="초기화">
              ⊙
            </button>
            <button type="button" data-zoom="out" aria-label="축소">
              −
            </button>
          </div>

          <div className="analysis-stage-caption">
            [ 탐색 중 · 드래그로 회전 · 휠로 확대/축소 ]
          </div>
        </section>

        <Card padding="none" className="analysis-feed">
          <div className="analysis-feed-head">
            <h1>분석 진행 상황</h1>
            <Badge variant={scenarioReady ? 'success' : 'running'} size="md">
              {eta}
            </Badge>
          </div>

          <div className="analysis-steps">
            {steps.map((step, index) => (
              <div key={step.label} className={['analysis-step', step.status].join(' ')}>
                <span className="analysis-step-index">
                  {step.status === 'done' ? '✓' : step.status === 'active' ? '◉' : index + 1}
                </span>
                <span className="analysis-step-name">{step.label}</span>
                <span className="analysis-step-time">{step.time}</span>
              </div>
            ))}
          </div>

          <div className="analysis-log" aria-label="분석 로그" ref={logScrollRef}>
            {logs.map((log, i) => (
              <div
                key={`${log.time}-${i}`}
                className={['analysis-log-line', log.tone].join(' ')}
              >
                <span>[{log.time}]</span>
                {log.text}
              </div>
            ))}
          </div>

          <div className="analysis-actions">
            <Button
              type="button"
              fullWidth
              disabled={!scenarioReady}
              onClick={() => navigate('/qa/scenario')}
            >
              시나리오 보기 →
            </Button>
          </div>
        </Card>
      </div>

      {selectedNode && (
        <NodeDetailModal node={selectedNode} onClose={() => setSelectedNode(null)} />
      )}
    </div>
  )
}

interface NodeDetailModalProps {
  node: SelectedNodeInfo
  onClose: () => void
}

function NodeDetailModal({ node, onClose }: NodeDetailModalProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { data, depth } = node
  const isErr = !!data.isError
  // Mock per-page details — these would come from analysis output in real flow
  const components =
    data.type === 'PAYMENT'
      ? [
          ['button.primary "주문하기"', '클릭됨'],
          ['input[name=card]', '입력됨'],
          ['input[name=cvc]', '입력됨'],
          ['select.installment', '변경됨'],
          ['checkbox.agree', '선택됨'],
          ['button.apply-coupon', '오류'],
        ]
      : data.type === 'AUTH'
        ? [
            ['input[name=id]', '입력됨'],
            ['input[name=password]', '입력됨'],
            ['button.submit', '클릭됨'],
          ]
        : data.type === 'SEARCH'
          ? [
              ['input[name=query]', '포커스'],
              ['button.search', '클릭됨'],
              ['a.result-item', '추적됨'],
            ]
          : [
              ['a.nav-link', '추적됨'],
              ['button.cta', '클릭됨'],
            ]

  const errors = isErr
    ? [
        ['오류 · 500 INTERNAL', `POST /api${data.url}/session · x-request-id 8af..`],
        [
          '콘솔 · 미처리 오류',
          "TypeError: Cannot read properties of undefined (reading 'amount')",
        ],
      ]
    : []

  return (
    <div
      className="node-modal-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="glass node-modal" role="dialog" aria-modal>
        <span className="hud-corner tl" aria-hidden />
        <span className="hud-corner tr" aria-hidden />
        <span className="hud-corner bl" aria-hidden />
        <span className="hud-corner br" aria-hidden />

        <div className="node-modal-head">
          <div>
            <div className="node-modal-url">https://www.naver.com{data.url}</div>
            <div className="node-modal-title">{data.name}</div>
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
          <span className="node-tag type">페이지 · {data.type}</span>
          <span className="node-tag">상태 · {data.status}</span>
          <span className="node-tag">깊이 · {depth}</span>
          <span className="node-tag">DURATION · 2.4s</span>
        </div>

        <div className="node-modal-grid">
          <div className="node-modal-panel">
            <div className="node-mp-title">상호작용 요소 · {components.length}개</div>
            <div className="node-comp-list">
              {components.map(([sel, action]) => (
                <div key={sel} className="node-comp">
                  <span>{sel}</span>
                  <b>{action}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="node-modal-panel">
            <div className="node-mp-title">
              발견된 오류 · {errors.length}건
            </div>
            {errors.length > 0 ? (
              <div className="node-err-list">
                {errors.map(([code, msg]) => (
                  <div key={code} className="node-err-item">
                    <div className="node-err-code">{code}</div>
                    <div className="node-err-msg">{msg}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="node-err-empty">발견된 오류가 없습니다</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
