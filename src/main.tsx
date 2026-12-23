import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { applyDarkSlateMode, getSavedDarkSlateMode } from './services/theme';
import { App } from './App';

applyDarkSlateMode(getSavedDarkSlateMode());

// Safely recover from stale hashed chunk loads right after a production deployment
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    const key = 'nuzum_vite_preload_reloaded';
    try {
      const last = Number(sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 15000) {
        sessionStorage.setItem(key, String(Date.now()));
        event.preventDefault();
        window.location.reload();
      }
    } catch {
      // Ignore storage restrictions
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
