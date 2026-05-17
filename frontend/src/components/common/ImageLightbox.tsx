import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

interface ImageLightboxProps {
  src: string
  alt?: string
  onClose: () => void
  // 좌/우 네비게이션 — 시나리오 스텝 같은 이미지 시퀀스에서 라이트박스를
  // 닫지 않고 이전/다음 스크린샷으로 넘어갈 수 있게 한다. 콜백을 넘기는 쪽이
  // 양 끝(prev/next 없음)을 hasPrev/hasNext 로 알린다.
  onPrev?: () => void
  onNext?: () => void
  hasPrev?: boolean
  hasNext?: boolean
}

const MIN_SCALE = 1
const MAX_SCALE = 6
const WHEEL_FACTOR = 1.18

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

export default function ImageLightbox({
  src,
  alt,
  onClose,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
}: ImageLightboxProps) {
  const [scale, setScale] = useState(1)
  const [tx, setTx] = useState(0)
  const [ty, setTy] = useState(0)
  const [dragging, setDragging] = useState(false)
  const dragStart = useRef({ x: 0, y: 0, tx: 0, ty: 0 })
  const imgRef = useRef<HTMLImageElement | null>(null)
  // Keep state in refs so the wheel listener (attached natively, non-passive)
  // can read the latest values without re-binding.
  const scaleRef = useRef(scale)
  const txRef = useRef(tx)
  const tyRef = useRef(ty)
  useEffect(() => {
    scaleRef.current = scale
    txRef.current = tx
    tyRef.current = ty
  }, [scale, tx, ty])

  // Body scroll lock + Escape / 좌우 화살표 / 줌 단축키
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === '+' || e.key === '=') zoomAtCenter(WHEEL_FACTOR)
      else if (e.key === '-' || e.key === '_') zoomAtCenter(1 / WHEEL_FACTOR)
      else if (e.key === '0') reset()
      else if (e.key === 'ArrowLeft' && onPrev && (hasPrev ?? true)) onPrev()
      else if (e.key === 'ArrowRight' && onNext && (hasNext ?? true)) onNext()
    }
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, onPrev, onNext, hasPrev, hasNext])

  // src 가 바뀌면 (좌/우 이동) zoom/pan 을 초기화 — 이전 이미지의 확대 상태가
  // 다음 이미지에 잘못 적용되는 걸 막는다.
  useEffect(() => {
    setScale(1)
    setTx(0)
    setTy(0)
  }, [src])

  // Drag-to-pan — global mousemove/up so user can pan while leaving the image.
  useEffect(() => {
    if (!dragging) return
    const onMove = (e: MouseEvent) => {
      setTx(dragStart.current.tx + (e.clientX - dragStart.current.x))
      setTy(dragStart.current.ty + (e.clientY - dragStart.current.y))
    }
    const onUp = () => setDragging(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragging])

  // Wheel zoom toward cursor — registered as non-passive so we can preventDefault.
  useEffect(() => {
    const img = imgRef.current
    if (!img) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = img.getBoundingClientRect()
      // World coordinate of the cursor in the un-transformed image space, where
      // (0,0) is the image's center.
      const cx = rect.left + rect.width / 2
      const cy = rect.top + rect.height / 2
      const curScale = scaleRef.current
      const px = (e.clientX - cx - txRef.current) / curScale
      const py = (e.clientY - cy - tyRef.current) / curScale
      const factor = e.deltaY < 0 ? WHEEL_FACTOR : 1 / WHEEL_FACTOR
      const next = clamp(curScale * factor, MIN_SCALE, MAX_SCALE)
      // Reposition so the same world point stays under the cursor.
      const newTx = e.clientX - cx - px * next
      const newTy = e.clientY - cy - py * next
      setScale(next)
      if (next === 1) {
        setTx(0)
        setTy(0)
      } else {
        setTx(newTx)
        setTy(newTy)
      }
    }
    img.addEventListener('wheel', onWheel, { passive: false })
    return () => img.removeEventListener('wheel', onWheel)
  }, [])

  const reset = () => {
    setScale(1)
    setTx(0)
    setTy(0)
  }

  const zoomAtCenter = (factor: number) => {
    setScale((s) => {
      const next = clamp(s * factor, MIN_SCALE, MAX_SCALE)
      if (next === 1) {
        setTx(0)
        setTy(0)
      }
      return next
    })
  }

  const onMouseDownImg = (e: React.MouseEvent) => {
    if (scale <= 1) return
    e.preventDefault()
    setDragging(true)
    dragStart.current = { x: e.clientX, y: e.clientY, tx, ty }
  }

  const onClickImg = (e: React.MouseEvent) => {
    // 확대 상태에서는 단일 클릭으로 닫히지 않게 (드래그 종료 시 click도 발생할 수 있음).
    if (scale > 1) {
      e.stopPropagation()
      return
    }
    onClose()
  }

  // Portal로 document.body 에 띄워야 부모의 overflow:hidden / backdrop-filter /
  // transform 으로 만들어진 stacking/containing block 을 모두 탈출해 진짜 풀스크린이 된다.
  if (typeof document === 'undefined') return null

  return createPortal(
    <div
      className="image-lightbox-bg"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      role="dialog"
      aria-modal
    >
      <button
        type="button"
        className="image-lightbox-close"
        onClick={onClose}
        aria-label="닫기"
      >
        ×
      </button>
      {onPrev && (
        <button
          type="button"
          className="image-lightbox-nav prev"
          onClick={(e) => {
            e.stopPropagation()
            if (hasPrev ?? true) onPrev()
          }}
          disabled={hasPrev === false}
          aria-label="이전 스크린샷 (←)"
          title="이전 스크린샷 (←)"
        >
          ‹
        </button>
      )}
      {onNext && (
        <button
          type="button"
          className="image-lightbox-nav next"
          onClick={(e) => {
            e.stopPropagation()
            if (hasNext ?? true) onNext()
          }}
          disabled={hasNext === false}
          aria-label="다음 스크린샷 (→)"
          title="다음 스크린샷 (→)"
        >
          ›
        </button>
      )}
      <img
        ref={imgRef}
        className="image-lightbox-img"
        src={src}
        alt={alt ?? ''}
        draggable={false}
        onMouseDown={onMouseDownImg}
        onClick={onClickImg}
        style={{
          transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
          cursor:
            scale > 1
              ? dragging
                ? 'grabbing'
                : 'grab'
              : 'zoom-out',
          transition: dragging ? 'none' : 'transform 0.18s ease',
        }}
      />
      <div
        className="image-lightbox-controls"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="ilb-ctrl-btn"
          onClick={() => zoomAtCenter(1 / WHEEL_FACTOR)}
          disabled={scale <= MIN_SCALE}
          aria-label="축소"
          title="축소 (단축키 -)"
        >
          −
        </button>
        <button
          type="button"
          className="ilb-ctrl-btn reset"
          onClick={reset}
          aria-label="원래 크기"
          title="원래 크기 (단축키 0)"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          className="ilb-ctrl-btn"
          onClick={() => zoomAtCenter(WHEEL_FACTOR)}
          disabled={scale >= MAX_SCALE}
          aria-label="확대"
          title="확대 (단축키 +)"
        >
          +
        </button>
      </div>
    </div>,
    document.body,
  )
}
