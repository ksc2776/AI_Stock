/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        atelier: {
          bg: '#0F1115',
          panel: '#161922',
          card: '#1E2330',
          border: '#2B3245',
          accent: '#D4A574',
          muted: '#94A3B8',
        },
      },
    },
  },
  plugins: [],
};
