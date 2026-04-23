type SpinnerSize = 'sm' | 'md' | 'lg'

interface LoadingSpinnerProps {
  size?: SpinnerSize
  className?: string
  label?: string
}

const sizeClasses: Record<SpinnerSize, string> = {
  sm: 'h-4 w-4 border-2',
  md: 'h-8 w-8 border-2',
  lg: 'h-12 w-12 border-3',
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
          'rounded-full border-slate-200 border-t-brand-600 animate-spin',
          sizeClasses[size],
        ].join(' ')}
      />
      {label && <p className="text-sm text-slate-500">{label}</p>}
      <span className="sr-only">로딩 중...</span>
    </div>
  )
}
