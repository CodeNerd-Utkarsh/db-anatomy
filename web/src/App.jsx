import { useEffect, useState } from 'react';
import Shell from './components/Shell.jsx';
import TopBar from './components/TopBar.jsx';
import { usePersistentState } from './hooks/usePersistentState.js';

export default function App() {
  // 'checking' → 'ok' | 'down': can the browser reach the Hono server?
  const [apiStatus, setApiStatus] = useState(/** @type {'checking' | 'ok' | 'down'} */ ('checking'));

  // index.html already set data-theme before React started; begin from that.
  const [theme, setTheme] = usePersistentState(
    'theme',
    /** @type {'light' | 'dark'} */ (document.documentElement.dataset.theme),
  );

  useEffect(() => {
    fetch('/api/health')
      .then((res) => setApiStatus(res.ok ? 'ok' : 'down'))
      .catch(() => setApiStatus('down'));
  }, []); // [] = run once, after the first render

  // Whenever the theme changes, update <html data-theme>; tokens.css does the rest.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const toggleTheme = () => setTheme(theme === 'dark' ? 'light' : 'dark');

  return <Shell topBar={<TopBar apiStatus={apiStatus} theme={theme} onToggleTheme={toggleTheme} />} />;
}
