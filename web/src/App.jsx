import { useEffect, useState } from 'react';

// Placeholder shell. The real layout (sidebar, editor, right panel) arrives in issue #3.
export default function App() {
  // 'checking' → 'ok' | 'down': shows whether the browser can reach the Hono server.
  const [api, setApi] = useState('checking');

  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? setApi('ok') : setApi('down')))
      .catch(() => setApi('down'));
  }, []); // [] = run once, after the first render

  return (
    <main className="shell">
      <h1>DB Anatomy</h1>
      <p>Dissect a database, one query at a time.</p>
      <p className={`status status-${api}`}>API: {api}</p>
    </main>
  );
}
