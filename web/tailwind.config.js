/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        midnight: { 950: '#04070f', 900: '#070c18', 800: '#0b1324', 700: '#111b31', 600: '#18253f', 500: '#22324f' },
        charcoal: { 800: '#121824', 700: '#1a2233', 600: '#242e42' },
        electric: { 100: '#cffafe', 200: '#a5f3fc', 300: '#67e8f9', 400: '#22d3ee', 500: '#06b6d4', 600: '#0891b2' },
      },
      fontFamily: {
        display: ['"Sora"', 'system-ui', 'sans-serif'],
        sans: ['"Inter"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 0 1px rgba(34,211,238,0.18), 0 18px 60px -24px rgba(34,211,238,0.35)',
        card: '0 24px 60px -32px rgba(0,0,0,0.8)',
      },
      backgroundImage: {
        'grid-fade': 'radial-gradient(ellipse at top, rgba(34,211,238,0.12), transparent 55%), linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)',
      },
      backgroundSize: { grid: 'auto, 56px 56px, 56px 56px' },
      keyframes: {
        'fog-drift': { '0%,100%': { transform: 'translate3d(0,0,0)' }, '50%': { transform: 'translate3d(3%, -2%, 0) scale(1.05)' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
      },
      animation: { 'fog-drift': 'fog-drift 18s ease-in-out infinite', shimmer: 'shimmer 1.6s infinite' },
    },
  },
  plugins: [],
};
