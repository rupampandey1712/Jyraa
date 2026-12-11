/**
 * Light, dark, or follow the operating system. The choice lives in
 * localStorage; the resolved theme is a data-theme attribute on <html>, which
 * every colour variable keys off. THEME_BOOT_SCRIPT applies it before first
 * paint so a dark-mode user never sees a white flash.
 */
export type ThemePreference = 'light' | 'dark' | 'system';

export const THEME_STORAGE_KEY = 'zyraa-theme';

export const THEME_BOOT_SCRIPT = `(function(){try{var p=localStorage.getItem('${THEME_STORAGE_KEY}');var d=p==='dark'||(p!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.setAttribute('data-theme',d?'dark':'light');}catch(e){document.documentElement.setAttribute('data-theme','light');}})();`;

const systemQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

export function getThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

function resolve(preference: ThemePreference): 'light' | 'dark' {
  if (preference === 'system') return systemQuery().matches ? 'dark' : 'light';
  return preference;
}

/** Set the theme on <html>, fading colours across rather than snapping. */
export function applyTheme(preference: ThemePreference, animate = true): void {
  const root = document.documentElement;
  const next = resolve(preference);
  if (root.getAttribute('data-theme') === next) return;
  if (animate) {
    root.setAttribute('data-theme-switching', '');
    window.setTimeout(() => root.removeAttribute('data-theme-switching'), 300);
  }
  root.setAttribute('data-theme', next);
}

export function setThemePreference(preference: ThemePreference): void {
  if (preference === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY);
  else window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  applyTheme(preference);
}

/** Follow OS changes while the preference is "system". Returns an unsubscribe. */
export function watchSystemTheme(): () => void {
  const query = systemQuery();
  const onChange = () => {
    if (getThemePreference() === 'system') applyTheme('system');
  };
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
