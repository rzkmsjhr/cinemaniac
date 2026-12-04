import { STORAGE_SCHEME } from './storage';

const colorSchemeMedia =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

export function getSystemScheme(): 'dark' | 'light' {
  return colorSchemeMedia && colorSchemeMedia.matches ? 'dark' : 'light';
}

export function getStoredScheme(): 'dark' | 'light' | null {
  try {
    const val = localStorage.getItem(STORAGE_SCHEME);
    return val === 'light' || val === 'dark' ? val : null;
  } catch {
    return null;
  }
}

export function getRenderedScheme(): 'dark' | 'light' {
  return getStoredScheme() || getSystemScheme();
}

export function syncThemeUI(toggleBtn: HTMLElement | null): void {
  const stored = getStoredScheme();
  const rendered = stored || getSystemScheme();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = stored || 'light dark';
  }
  document.documentElement.dataset.theme = rendered;
  if (toggleBtn) {
    const isDark = rendered === 'dark';
    toggleBtn.setAttribute('aria-checked', String(isDark));
    toggleBtn.title = isDark
      ? 'Dark theme active (switch to light)'
      : 'Light theme active (switch to dark)';
  }
}

export function toggleTheme(toggleBtn: HTMLElement | null): void {
  const target: 'dark' | 'light' = getRenderedScheme() === 'dark' ? 'light' : 'dark';
  const sys = getSystemScheme();
  try {
    if (target !== sys) {
      localStorage.setItem(STORAGE_SCHEME, target);
    } else {
      localStorage.removeItem(STORAGE_SCHEME);
    }
  } catch {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) meta.content = target;
    document.documentElement.dataset.theme = target;
  }
  syncThemeUI(toggleBtn);
}

export function bindThemeListeners(toggleBtn: HTMLElement | null): void {
  if (colorSchemeMedia && colorSchemeMedia.addEventListener) {
    colorSchemeMedia.addEventListener('change', () => syncThemeUI(toggleBtn));
  }
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_SCHEME) syncThemeUI(toggleBtn);
  });
}
