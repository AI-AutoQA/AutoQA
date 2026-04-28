/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        /* Edge-blue: the liquid-glass rim color */
        edge: {
          DEFAULT: 'rgba(140, 205, 255, 0.4)',
          soft: 'rgba(120, 190, 255, 0.25)',
          line: 'rgba(140, 205, 255, 0.3)',
          glow: 'rgba(90, 170, 255, 0.2)',
          wide: 'rgba(60, 140, 240, 0.08)',
        },
        /* Sky/cyan brand — kept on `brand` for legacy class hits */
        brand: {
          50: '#f0f9ff',
          100: '#e0f1ff',
          200: '#bae0ff',
          300: '#8ccdff',
          400: '#5aaaff',
          500: '#38bdf8',
          600: '#0ea5e9',
          700: '#0284c7',
          800: '#075985',
          900: '#0c4a6e',
        },
        /* Icy cyan accent (CTAs, primary highlights) */
        accent: {
          DEFAULT: '#c8e7ff',
          soft: '#e0f1ff',
          dim: 'rgba(200, 231, 255, 0.5)',
          glow: 'rgba(200, 231, 255, 0.4)',
        },
        /* Gold accent — AutoQA logo & dashboard label */
        gold: {
          200: '#fde68a',
          400: '#fcd34d',
          500: '#fbbf24',
          600: '#eab308',
        },
        /* Pure-black space */
        space: {
          950: '#000104',
          900: '#000206',
          800: '#01040d',
          700: '#020816',
          600: '#050b1f',
        },
        /* Ink (text) ladder */
        ink: {
          DEFAULT: '#ffffff',
          soft: 'rgba(235, 245, 255, 0.92)',
          dim: 'rgba(210, 225, 250, 0.7)',
          mute: 'rgba(200, 220, 245, 0.55)',
        },
        /* Glass fills (use sparingly, the magic is in shadows) */
        glass: {
          DEFAULT: 'rgba(255, 255, 255, 0.014)',
          strong: 'rgba(255, 255, 255, 0.04)',
          input: 'rgba(255, 255, 255, 0.02)',
        },
        /* Status (icy semantic) */
        status: {
          ok: '#a8ffd9',
          warn: '#ffc48a',
          err: '#ff8699',
        },
      },
      maxWidth: {
        content: '1280px',
      },
      boxShadow: {
        /* Liquid-glass card — multi-layer inset rim + drop */
        glass:
          'inset 0 0 0 1px rgba(255, 255, 255, 0.18), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.7), ' +
          'inset 0 8px 20px -8px rgba(255, 255, 255, 0.35), ' +
          'inset 18px 0 36px -18px rgba(255, 255, 255, 0.25), ' +
          'inset -18px 0 36px -18px rgba(255, 255, 255, 0.25), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.35), ' +
          'inset 0 -10px 22px -10px rgba(140, 205, 255, 0.2), ' +
          '0 30px 80px rgba(0, 10, 40, 0.3), ' +
          '0 8px 24px rgba(0, 10, 40, 0.2)',
        /* Hover lift */
        'glass-hover':
          'inset 0 0 0 1px rgba(180, 220, 255, 0.35), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.85), ' +
          'inset 0 8px 20px -8px rgba(255, 255, 255, 0.4), ' +
          'inset 22px 0 40px -22px rgba(180, 220, 255, 0.4), ' +
          'inset -22px 0 40px -22px rgba(180, 220, 255, 0.4), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.5), ' +
          'inset 0 -12px 24px -12px rgba(140, 205, 255, 0.3), ' +
          '0 24px 48px rgba(0, 10, 40, 0.45)',
        /* Form-control glass (tighter, no outer drop) */
        input:
          'inset 0 0 0 1px rgba(255, 255, 255, 0.15), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.5), ' +
          'inset 12px 0 24px -12px rgba(255, 255, 255, 0.18), ' +
          'inset -12px 0 24px -12px rgba(255, 255, 255, 0.18), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.25)',
        'input-focus':
          'inset 0 0 0 1px rgba(180, 220, 255, 0.55), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.8), ' +
          'inset 14px 0 30px -14px rgba(180, 220, 255, 0.35), ' +
          'inset -14px 0 30px -14px rgba(180, 220, 255, 0.35), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.5), ' +
          '0 0 0 4px rgba(140, 205, 255, 0.1), ' +
          '0 0 28px rgba(90, 170, 255, 0.22)',
        /* Button — neutral glass */
        btn:
          'inset 0 0 0 1px rgba(255, 255, 255, 0.22), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.7), ' +
          'inset 16px 0 32px -16px rgba(255, 255, 255, 0.28), ' +
          'inset -16px 0 32px -16px rgba(255, 255, 255, 0.28), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.4), ' +
          'inset 0 -12px 22px -12px rgba(140, 205, 255, 0.18)',
        'btn-hover':
          'inset 0 0 0 1px rgba(255, 255, 255, 0.4), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.9), ' +
          'inset 18px 0 38px -18px rgba(255, 255, 255, 0.4), ' +
          'inset -18px 0 38px -18px rgba(255, 255, 255, 0.4), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.55), ' +
          '0 0 28px rgba(140, 205, 255, 0.25)',
        /* Button — primary (icy cyan core) */
        'btn-primary':
          'inset 0 0 0 1px rgba(200, 230, 255, 0.55), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.9), ' +
          'inset 20px 0 40px -20px rgba(220, 240, 255, 0.5), ' +
          'inset -20px 0 40px -20px rgba(220, 240, 255, 0.5), ' +
          'inset 0 -2px 1px -1px rgba(180, 220, 255, 0.7), ' +
          'inset 0 -14px 28px -14px rgba(140, 205, 255, 0.4), ' +
          '0 0 44px rgba(90, 170, 255, 0.3), ' +
          '0 8px 24px rgba(0, 30, 80, 0.4)',
        'btn-primary-hover':
          'inset 0 0 0 1px rgba(220, 240, 255, 0.85), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 1), ' +
          'inset 24px 0 48px -24px rgba(230, 245, 255, 0.7), ' +
          'inset -24px 0 48px -24px rgba(230, 245, 255, 0.7), ' +
          'inset 0 -2px 1px -1px rgba(200, 230, 255, 0.85), ' +
          'inset 0 -16px 32px -16px rgba(140, 205, 255, 0.55), ' +
          '0 0 64px rgba(90, 170, 255, 0.5), ' +
          '0 8px 28px rgba(0, 30, 80, 0.5)',
        /* Pill-tab segmented track */
        seg:
          'inset 0 0 0 1px rgba(255, 255, 255, 0.16), ' +
          'inset 0 2px 1px -1px rgba(255, 255, 255, 0.45), ' +
          'inset 10px 0 20px -10px rgba(255, 255, 255, 0.18), ' +
          'inset -10px 0 20px -10px rgba(255, 255, 255, 0.18)',
        'seg-active':
          'inset 0 0 0 1px rgba(255, 255, 255, 0.2), ' +
          'inset 0 1px 0 rgba(255, 255, 255, 0.45), ' +
          'inset 0 -1px 0 rgba(180, 220, 255, 0.3)',
        /* Solid status badges with outer glow */
        'badge-ok':
          '0 0 20px rgba(34,197,94,0.7), inset 0 0 0 1px rgba(134,239,172,0.5)',
        'badge-warn':
          '0 0 20px rgba(202,138,4,0.7), inset 0 0 0 1px rgba(250,204,21,0.5)',
        'badge-err':
          '0 0 22px rgba(244,63,94,0.8), inset 0 0 0 1px rgba(253,164,175,0.5)',
        'badge-run':
          '0 0 20px rgba(59,130,246,0.7), inset 0 0 0 1px rgba(147,197,253,0.5)',
      },
      backdropBlur: {
        glass: '3px',
      },
      keyframes: {
        twinkle: {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '1' },
        },
        readyPulse: {
          '0%, 100%': { boxShadow: 'var(--tw-shadow, 0 0 0 transparent)' },
        },
      },
      animation: {
        twinkle: 'twinkle 4s ease-in-out infinite alternate',
      },
    },
  },
  plugins: [],
}