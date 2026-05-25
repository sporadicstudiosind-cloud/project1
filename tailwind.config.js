/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      colors: {
        theme: {
          primary:    'var(--bg-primary)',
          secondary:  'var(--bg-secondary)',
          tertiary:   'var(--bg-tertiary)',
          hover:      'var(--bg-hover)',
          card:       'var(--bg-card)',
          accent:     'var(--accent)',
          'accent-h': 'var(--accent-hover)',
          'accent-l': 'var(--accent-light)',
          tp:         'var(--text-primary)',
          ts:         'var(--text-secondary)',
          tm:         'var(--text-muted)',
          border:     'var(--border)',
          online:     'var(--online)',
          danger:     'var(--danger)',
          warning:    'var(--warning)',
        },
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', '-apple-system', 'sans-serif'],
      },
      animation: {
        'slide-in-left': 'slideInLeft 0.18s ease-out',
        'slide-in-up':   'slideInUp 0.18s ease-out',
        'fade-in':       'fadeIn 0.2s ease-out',
        'bounce-in':     'bounceIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
        'pulse-dot':     'pulseDot 2s ease-in-out infinite',
        'shake':         'shake 0.4s ease-in-out',
      },
      keyframes: {
        slideInLeft: {
          from: { transform: 'translateX(-12px)', opacity: '0' },
          to:   { transform: 'translateX(0)',     opacity: '1' },
        },
        slideInUp: {
          from: { transform: 'translateY(10px)', opacity: '0' },
          to:   { transform: 'translateY(0)',    opacity: '1' },
        },
        fadeIn: {
          from: { opacity: '0' },
          to:   { opacity: '1' },
        },
        bounceIn: {
          '0%':   { transform: 'scale(0.75)', opacity: '0' },
          '60%':  { transform: 'scale(1.05)' },
          '100%': { transform: 'scale(1)',    opacity: '1' },
        },
        pulseDot: {
          '0%, 100%': { transform: 'scale(1)',    opacity: '1' },
          '50%':      { transform: 'scale(1.25)', opacity: '0.7' },
        },
        shake: {
          '0%, 100%': { transform: 'translateX(0)' },
          '20%':      { transform: 'translateX(-6px)' },
          '40%':      { transform: 'translateX(6px)' },
          '60%':      { transform: 'translateX(-4px)' },
          '80%':      { transform: 'translateX(4px)' },
        },
      },
      boxShadow: {
        'theme-lg': '0 8px 32px rgba(0,0,0,0.4)',
        'theme-sm': '0 2px 8px rgba(0,0,0,0.3)',
        'glow':     '0 0 16px var(--accent)',
      },
    },
  },
  plugins: [],
};
