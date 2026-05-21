import { HTMLAttributes } from 'react'

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg'
  /** Add iridescent HUD corner brackets (4 small L-shapes) */
  hudCorners?: boolean
}

interface CardHeaderProps extends HTMLAttributes<HTMLDivElement> {}
interface CardBodyProps extends HTMLAttributes<HTMLDivElement> {}
interface CardFooterProps extends HTMLAttributes<HTMLDivElement> {}

const paddingClasses = {
  none: '',
  sm: 'p-4',
  md: 'p-6',
  lg: 'p-8',
}

/**
 * Liquid-glass card. Pairs `.glass` from global.css (multi-layer inset
 * shadows + top sparkle) with optional HUD corners.
 */
function Card({
  padding = 'md',
  hudCorners = false,
  className = '',
  children,
  ...props
}: CardProps) {
  return (
    <div className={['glass', paddingClasses[padding], className].filter(Boolean).join(' ')} {...props}>
      {hudCorners && (
        <>
          <span className="hud-corner tl" aria-hidden />
          <span className="hud-corner tr" aria-hidden />
          <span className="hud-corner bl" aria-hidden />
          <span className="hud-corner br" aria-hidden />
        </>
      )}
      {children}
    </div>
  )
}

function CardHeader({ className = '', children, ...props }: CardHeaderProps) {
  return (
    <div
      className={['pb-4 border-b border-white/10', className].filter(Boolean).join(' ')}
      {...props}
    >
      {children}
    </div>
  )
}

function CardBody({ className = '', children, ...props }: CardBodyProps) {
  return (
    <div className={['py-4', className].filter(Boolean).join(' ')} {...props}>
      {children}
    </div>
  )
}

function CardFooter({ className = '', children, ...props }: CardFooterProps) {
  return (
    <div
      className={['pt-4 border-t border-white/10', className].filter(Boolean).join(' ')}
      {...props}
    >
      {children}
    </div>
  )
}

Card.Header = CardHeader
Card.Body = CardBody
Card.Footer = CardFooter

export default Card