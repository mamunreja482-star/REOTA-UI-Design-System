import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Apply persisted light/dark theme synchronously before React mounts to prevent flashes
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    let savedTheme: string | null = null;
    const rawPrefs = window.localStorage.getItem('mun_ui_prefs_v1');
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs) as { theme?: string };
      if (parsed.theme === 'dark' || parsed.theme === 'light') {
        savedTheme = parsed.theme;
      }
    }
    if (!savedTheme) {
      const fallback = window.localStorage.getItem('mun_theme');
      if (fallback === 'dark' || fallback === 'light') {
        savedTheme = fallback;
      }
    }
    const isDark = savedTheme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  } catch {
    // Ignore storage access errors
  }
}

createRoot(document.getElementById('root')!).render(<App />);
