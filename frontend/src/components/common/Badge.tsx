type BadgeVariant = 'default' | 'success' | 'error' | 'warning' | 'info' | 'pending' | 'running'
type BadgeSize = 'sm' | 'md'

interface BadgeProps {
  variant?: BadgeVariant
  size?: BadgeSize
  children: React.ReactNode
  className?: string
}

/**
 * Status badge — solid fill + outer color glow + inner ring, matching the
 * 성공/경고/실패/실행중 chips in the prototype dashboard.
 */
const variantClasses: Record<BadgeVariant, string> = {
  default:
    'bg-white/[0.06] text-ink-soft shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18)]',
  success: 'bg-emerald-700 text-white shadow-badge-ok',
  error: 'bg-rose-700 text-white shadow-badge-err',
  warning: 'bg-amber-700 text-white shadow-badge-warn',
  info: 'bg-blue-700 text-white shadow-badge-run',
  pending:
    'bg-white/[0.06] text-ink-dim shadow-[inset_0_0_0_1px_rgba(255,255,255,0.15)]',
  running: 'bg-blue-700 text-white shadow-badge-run',
}

const sizeClasses: Record<BadgeSize, string> = {
  sm: 'px-3 py-1 text-xs',
  md: 'px-4 py-1.5 text-sm',
}

export default function Badge({
  variant = 'default',
  size = 'sm',
  children,
  className = '',
}: BadgeProps) {
  const isPulsing = variant === 'running'

  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 rounded-lg font-extrabold tracking-[0.06em]',
        variantClasses[variant],
        sizeClasses[size],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {isPulsing && (
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-300 opacity-75" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-blue-200" />
        </span>
      )}
      {children}
    </span>
  )
}