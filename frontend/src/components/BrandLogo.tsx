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
      <img
        src="/AutoQA_logo.png"
        alt="AutoQA"
        className="brand-mark"
        style={{ width: markSize, height: markSize }}
      />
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
