/**
 * The bar across the top: app name, API status and theme switch.
 *
 * @param {object} props
 * @param {'checking' | 'ok' | 'down'} props.apiStatus
 * @param {'light' | 'dark'} props.theme
 * @param {() => void} props.onToggleTheme
 */
export default function TopBar({ apiStatus, theme, onToggleTheme }) {
  const statusText = { checking: 'Connecting…', ok: 'Server connected', down: 'Server offline' };

  return (
    <header className="topbar">
      <h1 className="topbar-title">
        DB Anatomy <span className="topbar-tagline">Dissect a database, one query at a time</span>
      </h1>
      <div className="topbar-actions">
        {/* role="status" makes screen readers announce changes */}
        <span className={`api-status api-status-${apiStatus}`} role="status">
          <span className="api-status-dot" aria-hidden="true" />
          {statusText[apiStatus]}
        </span>
        <button type="button" className="button" onClick={onToggleTheme}>
          {theme === 'dark' ? 'Light theme' : 'Dark theme'}
        </button>
      </div>
    </header>
  );
}
