/** @type {import('tailwindcss').Config} */
const plugin = require('tailwindcss/plugin');

/*
 * Every colour ramp is a set of CSS variables, so one attribute on <html>
 * (data-theme="dark") re-tones every utility in the app without touching markup.
 *
 * Neutrals: the pages are written against Tailwind's `slate` scale. Light mode
 * maps it to Fluent's warm neutrals; dark mode gets its own ramp in the same
 * order (50 is the quietest fill, 950 the strongest text), tuned so the steps
 * pages use for text (500 and up) keep at least 4.5:1 on dark surfaces.
 *
 * Colour ramps: in dark mode each ramp is reversed, so a pale tint (rose-50)
 * becomes a deep wash and dark text (rose-700) becomes a light one, which is
 * how the pages already pair them.
 */
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900];
const NEUTRAL_STEPS = [...STEPS, 950];

const neutralLight = ['#faf9f8', '#f3f2f1', '#e1dfdd', '#c8c6c4', '#a19f9d', '#605e5c', '#484644', '#3b3a39', '#323130', '#252423', '#201f1e'];
const neutralDark = ['#292827', '#323130', '#3b3a39', '#484644', '#797775', '#b3b0ad', '#c8c6c4', '#d2d0ce', '#e1dfdd', '#edebe9', '#f3f2f1'];

const ramps = {
  /* Communication blue, the single accent. */
  accent: ['#eff6fc', '#deecf9', '#c7e0f4', '#a9d3f2', '#2b88d8', '#0078d4', '#106ebe', '#005a9e', '#004578', '#003966'],
  /* Fluent status ramps. Reserved for state, never for decoration. */
  success: ['#f1faf1', '#dff6dd', '#bdda9b', '#92c353', '#4f9b31', '#107c10', '#0e700e', '#0b5a0b', '#094509', '#063306'],
  danger: ['#fdf3f4', '#fdd8db', '#f7adb4', '#e9808b', '#d1555f', '#a4262c', '#8e2126', '#751b1f', '#5c1518', '#430f12'],
  warning: ['#fff9f5', '#fed9cc', '#fdb292', '#f7894a', '#da3b01', '#ca5010', '#a74109', '#8a3707', '#6d2b05', '#4f1f04'],
  purple: ['#f7f4fb', '#e8dff3', '#cfb8e8', '#b48fdb', '#8764b8', '#5c2e91', '#4f2780', '#41206a', '#331955', '#26123f'],
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
const scale = (name, steps) =>
  Object.fromEntries(steps.map((step) => [step, `rgb(var(--c-${name}-${step}) / <alpha-value>)`]));
const vars = (name, steps, values) =>
  Object.fromEntries(steps.map((step, i) => [`--c-${name}-${step}`, rgb(values[i])]));

const lightVars = { ...vars('neutral', NEUTRAL_STEPS, neutralLight) };
const darkVars = { ...vars('neutral', NEUTRAL_STEPS, neutralDark) };
for (const [name, values] of Object.entries(ramps)) {
  Object.assign(lightVars, vars(name, STEPS, values));
  Object.assign(darkVars, vars(name, STEPS, [...values].reverse()));
}

const neutral = scale('neutral', NEUTRAL_STEPS);
const accent = scale('accent', STEPS);
const success = scale('success', STEPS);
const danger = scale('danger', STEPS);
const warning = scale('warning', STEPS);
const purple = scale('purple', STEPS);

module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        slate: neutral,
        gray: neutral,
        /* Tailwind's own hues are folded onto the Fluent ramps so stray utilities stay on-palette. */
        primary: accent,
        sky: accent,
        blue: accent,
        emerald: success,
        green: success,
        rose: danger,
        red: danger,
        amber: warning,
        orange: warning,
        violet: purple,
        purple,
        indigo: purple,
      },
      /* `bg-white` means "a card", so it follows the surface colour; `text-white` stays white. */
      backgroundColor: {
        white: 'rgb(var(--c-surface) / <alpha-value>)',
      },
      borderRadius: {
        /* ADO corners: 2px on controls, 4px on cards. Nothing rounder. */
        DEFAULT: '4px',
        sm: '2px',
        md: '4px',
        lg: '4px',
        xl: '4px',
        '2xl': '4px',
        '3xl': '4px',
      },
      fontSize: {
        xs: ['12px', '16px'],
        sm: ['13px', '18px'],
        base: ['14px', '20px'],
        lg: ['16px', '22px'],
        xl: ['18px', '24px'],
        '2xl': ['20px', '28px'],
        '3xl': ['24px', '32px'],
      },
      boxShadow: {
        /* Fluent depth tokens; used only for things that genuinely float. */
        DEFAULT: '0 1.6px 3.6px rgba(0,0,0,0.13), 0 0.3px 0.9px rgba(0,0,0,0.1)',
        sm: '0 1.6px 3.6px rgba(0,0,0,0.13), 0 0.3px 0.9px rgba(0,0,0,0.1)',
        md: '0 3.2px 7.2px rgba(0,0,0,0.13), 0 0.6px 1.8px rgba(0,0,0,0.1)',
        lg: '0 6.4px 14.4px rgba(0,0,0,0.13), 0 1.2px 3.6px rgba(0,0,0,0.11)',
        xl: '0 25.6px 57.6px rgba(0,0,0,0.22), 0 4.8px 14.4px rgba(0,0,0,0.18)',
        none: 'none',
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => {
      addBase({
        ':root': { ...lightVars, '--c-surface': '255 255 255' },
        "[data-theme='dark']": { ...darkVars, '--c-surface': '37 36 35' },
      });
    }),
  ],
};
