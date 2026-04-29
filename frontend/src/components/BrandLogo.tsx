import { Link } from 'react-router-dom'

interface BrandLogoProps {
  /** Optional href — wraps the logo in a <Link> when provided */
  to?: string
  /** Wordmark scale (px). Mark size scales proportionally. Default 32. */
  size?: number
  className?: string
}

/**
 * AutoQA brand logo: geometric chevron mark with two counter-spinning rings,
 * paired with the Auto/QA wordmark (white + gold gradient).
 */
export default function BrandLogo({ to, size = 32, className = '' }: BrandLogoProps) {
  const markSize = Math.round(size * 1.35)

  const inner = (
    <span className={['inline-flex items-center gap-3', className].filter(Boolean).join(' ')}>
      <svg
        className="brand-mark"
        viewBox="0 0 44 44"
        style={{ width: markSize, height: markSize }}
        aria-hidden
      >
        {/* Outer dashed ring — slow spin */}
        <g className="ring-spin-slow">
          <circle
            cx="22"
            cy="22"
            r="20"
            fill="none"
            stroke="rgba(180, 220, 255, 0.45)"
            strokeWidth="1"
            strokeDasharray="2 4"
          />
        </g>
        {/* Inner ring — fast counter-spin */}
        <g className="ring-spin-fast">
          <circle
            cx="22"
            cy="22"
            r="14"
            fill="none"
            stroke="rgba(140, 205, 255, 0.55)"
            strokeWidth="0.7"
          />
          <circle cx="22" cy="8" r="1.2" fill="rgba(220, 240, 255, 0.9)" />
        </g>
        {/* Chevron A — main mark */}
        <path
          d="M 12,30 L 22,11 L 32,30"
          stroke="#ffffff"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
        {/* Gold accent inside the A */}
        <circle cx="22" cy="22" r="2" fill="#fbbf24" />
      </svg>
      <span
        className="brand-wordmark"
        style={{ fontSize: size, lineHeight: 1 }}
      >
        <span className="auto">Auto</span>
        <span className="qa">QA</span>
      </span>
    </span>
  )

  if (to) {
    return (
      <Link to={to} className="transition-[filter] duration-200 hover:brightness-125">
        {inner}
      </Link>
    )
  }
  return inner
}
