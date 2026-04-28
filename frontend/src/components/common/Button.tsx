import { ButtonHTMLAttributes, forwardRef } from 'react'

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger'
type ButtonSize = 'sm' | 'md' | 'lg'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  fullWidth?: boolean
}

/**
 * Liquid-glass button. Visual identity = multi-layer inset shadows + faint
 * tinted fill. Background colors are tints over the cosmic backdrop, so the
 * starfield/nebula shows through.
 */
const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'text-white bg-[rgba(140,205,255,0.12)] hover:bg-[rgba(140,205,255,0.2)] shadow-btn-primary hover:shadow-btn-primary-hover',
  secondary:
    'text-white bg-transparent hover:bg-white/[0.04] shadow-btn hover:shadow-btn-hover',
  outline:
    'text-white bg-transparent hover:bg-[rgba(140,205,255,0.08)] shadow-[inset_0_0_0_1px_rgba(180,220,255,0.4),inset_0_2px_1px_-1px_rgba(255,255,255,0.55),inset_10px_0_20px_-10px_rgba(180,220,255,0.25),inset_-10px_0_20px_-10px_rgba(180,220,255,0.25),inset_0_-2px_1px_-1px_rgba(180,220,255,0.4)] hover:shadow-[inset_0_0_0_1px_rgba(200,230,255,0.7),inset_0_2px_1px_-1px_rgba(255,255,255,0.85),inset_12px_0_24px_-12px_rgba(200,230,255,0.4),inset_-12px_0_24px_-12px_rgba(200,230,255,0.4),inset_0_-2px_1px_-1px_rgba(200,230,255,0.55),0_0_24px_rgba(140,205,255,0.25)]',
  ghost:
    'text-white bg-transparent hover:bg-white/[0.04] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.15),inset_0_1px_0_rgba(255,255,255,0.3)] hover:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.28),inset_0_1px_0_rgba(255,255,255,0.45),inset_10px_0_20px_-10px_rgba(255,255,255,0.2),inset_-10px_0_20px_-10px_rgba(255,255,255,0.2)]',
  danger:
    'text-white bg-[rgba(255,134,153,0.1)] hover:bg-[rgba(255,134,153,0.18)] shadow-[inset_0_0_0_1px_rgba(255,180,195,0.4),inset_0_2px_1px_-1px_rgba(255,255,255,0.7),inset_16px_0_32px_-16px_rgba(255,180,195,0.3),inset_-16px_0_32px_-16px_rgba(255,180,195,0.3),inset_0_-2px_1px_-1px_rgba(255,160,180,0.4),0_0_28px_rgba(244,63,94,0.25)]',
}

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'px-4 py-2 text-sm gap-1.5',
  md: 'px-6 py-3 text-base gap-2',
  lg: 'px-9 py-4 text-lg gap-2.5',
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      fullWidth = false,
      disabled,
      children,
      className = '',
      ...props
    },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={[
          'relative inline-flex items-center justify-center font-bold tracking-[0.01em]',
          'rounded-2xl border-0 overflow-hidden',
          'backdrop-blur-glass',
          'transition-[background-color,box-shadow,filter] duration-200',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-[rgba(200,230,255,0.55)] focus-visible:ring-offset-2 focus-visible:ring-offset-space-900',
          'disabled:opacity-40 disabled:cursor-not-allowed disabled:grayscale-[0.5]',
          variantClasses[variant],
          sizeClasses[size],
          fullWidth ? 'w-full' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        {...props}
      >
        {loading && (
          <svg className="animate-spin h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
            />
          </svg>
        )}
        {children}
      </button>
    )
  },
)
Button.displayName = 'Button'

export default Button