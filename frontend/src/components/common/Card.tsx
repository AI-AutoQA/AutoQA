import { HTMLAttributes } from 'react'

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg'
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

function Card({ padding = 'md', className = '', children, ...props }: CardProps) {
  return (
    <div
      className={[
        'bg-white rounded-xl border border-slate-200 shadow-sm',
        paddingClasses[padding],
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...props}
    >
      {children}
    </div>
  )
}

function CardHeader({ className = '', children, ...props }: CardHeaderProps) {
  return (
    <div
      className={['pb-4 border-b border-slate-100', className].filter(Boolean).join(' ')}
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
      className={['pt-4 border-t border-slate-100', className].filter(Boolean).join(' ')}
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
