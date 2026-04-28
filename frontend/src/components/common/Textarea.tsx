import { TextareaHTMLAttributes, forwardRef, useId } from 'react'

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string
  error?: string
  hint?: string
}

const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, error, hint, className = '', id, rows = 4, ...props }, ref) => {
    const generatedId = useId()
    const textareaId = id ?? generatedId

    return (
      <div className="flex flex-col gap-2">
        {label && (
          <label
            htmlFor={textareaId}
            className="text-xs font-bold uppercase tracking-[0.18em] text-ink-soft"
          >
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={textareaId}
          rows={rows}
          className={[
            'w-full rounded-2xl px-5 py-3.5 text-base text-white font-medium resize-none',
            'bg-transparent border-0 outline-none',
            'backdrop-blur-[2px]',
            'placeholder:text-[rgba(200,225,255,0.4)] placeholder:font-normal',
            'transition-[box-shadow] duration-200',
            'disabled:opacity-50 disabled:cursor-not-allowed',
            error
              ? 'shadow-[inset_0_0_0_1px_rgba(255,134,153,0.55),inset_0_2px_1px_-1px_rgba(255,255,255,0.6),inset_12px_0_24px_-12px_rgba(255,134,153,0.25),inset_-12px_0_24px_-12px_rgba(255,134,153,0.25),inset_0_-2px_1px_-1px_rgba(255,134,153,0.45)] focus:shadow-[inset_0_0_0_1px_rgba(255,134,153,0.7),inset_0_2px_1px_-1px_rgba(255,255,255,0.8),0_0_0_4px_rgba(255,134,153,0.1),0_0_28px_rgba(244,63,94,0.2)]'
              : 'shadow-input focus:shadow-input-focus',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          {...props}
        />
        {error && <p className="text-xs text-status-err font-medium">{error}</p>}
        {!error && hint && <p className="text-xs text-ink-mute font-medium">{hint}</p>}
      </div>
    )
  },
)
Textarea.displayName = 'Textarea'

export default Textarea