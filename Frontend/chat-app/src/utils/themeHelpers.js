const THEME_STORAGE_KEY = 'theme';

export const getStoredTheme = () => {
  if (typeof window === 'undefined') return 'dark';
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'dark';
};

export const resolveTheme = (preference) => {
  if (preference === 'light' || preference === 'dark') return preference;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
};

export const applyTheme = (preference) => {
  if (typeof document === 'undefined') return 'dark';
  const resolved = resolveTheme(preference);
  document.documentElement.dataset.theme = resolved;
  if (typeof window !== 'undefined') {
    localStorage.setItem(THEME_STORAGE_KEY, preference);
  }
  return resolved;
};
