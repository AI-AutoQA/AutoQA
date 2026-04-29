import { Outlet } from 'react-router-dom'
import BrandLogo from '@/components/BrandLogo'

/**
 * Auth shell. Renders the brand logo fixed top-left and a single viewport-
 * sized glass card. Card height is fixed (viewport-relative, capped) so that
 * every auth page — short (login) and long (signup, recovery) — renders at
 * the same size. Long content scrolls inside the card silently.
 */
export default function AuthLayout() {
  return (
    <>
      <div className="fixed left-8 top-7 z-50 max-md:left-4 max-md:top-4">
        <BrandLogo to="/onboarding" size={26} />
      </div>

      <div className="mx-auto flex min-h-screen max-w-[1500px] items-center justify-center px-4 py-8 max-md:py-24">
        <div
          className={[
            'glass auth-card-scroll',
            'flex w-full max-w-[440px] flex-col justify-center overflow-y-auto',
            /* card height + wrap padding (64px) === 100vh exactly,
               so the page never scrolls. */
            'h-[calc(100vh-64px)] max-h-[920px] min-h-[600px]',
            'px-10 py-5',
            'max-md:h-auto max-md:max-h-none max-md:min-h-0 max-md:px-7 max-md:py-10',
          ].join(' ')}
        >
          <Outlet />
        </div>
      </div>
    </>
  )
}
