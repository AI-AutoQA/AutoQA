type SpinnerSize = 'sm' | 'md' | 'lg'

interface LoadingSpinnerProps {
  size?: SpinnerSize
  className?: string
  label?: string
}

const sizeClasses: Record<SpinnerSize, string> = {
  sm: 'h-4 w-4 border-2',
  md: 'h-8 w-8 border-2',
  lg: 'h-12 w-12 border-[3px]',
}

export default function LoadingSpinner({
  size = 'md',
  className = '',
  label,
}: LoadingSpinnerProps) {
  return (
    <div className={`flex flex-col items-center gap-3 ${className}`} role="status">
      <div
        className={[
          'rounded-full animate-spin',
          'border-[rgba(200,225,255,0.15)] border-t-accent',
          sizeClasses[size],
        ].join(' ')}
        style={{ filter: 'drop-shadow(0 0 12px rgba(200, 231, 255, 0.4))' }}
      />
      {label && (
        <p className="text-sm font-mono uppercase tracking-[0.1em] text-ink-mute">
          {label}
        </p>
      )}
      <span className="sr-only">로딩 중...</span>
    </div>
  )
}