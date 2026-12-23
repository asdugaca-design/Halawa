import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Cairo', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        tajawal: ['Tajawal', 'Cairo', 'sans-serif'],
        almarai: ['Almarai', 'Cairo', 'sans-serif'],
        amiri: ['Amiri', 'Cairo', 'serif'],
      },
      colors: {
        stoneBg: '#F6F7F4',
        forest: {
          DEFAULT: 'rgb(var(--primary-rgb) / <alpha-value>)',
          light: 'rgb(var(--primary-light-rgb) / <alpha-value>)',
          soft: 'rgb(var(--primary-soft-rgb) / <alpha-value>)',
          dark: 'rgb(var(--primary-dark-rgb) / <alpha-value>)',
        },
        amberAccent: {
          DEFAULT: 'rgb(var(--accent-rgb) / <alpha-value>)',
          light: 'rgb(var(--accent-light-rgb) / <alpha-value>)',
          dark: 'rgb(var(--accent-dark-rgb) / <alpha-value>)',
        },
        slateText: '#1F2937',
      },
    },
  },
  plugins: [],
};

export default config;
