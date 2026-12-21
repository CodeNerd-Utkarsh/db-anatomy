/**
 * The bar across the top: app name, mode switch, API status, and the view buttons:
 * theme, presentation mode, keyboard shortcuts.
 *
 * @param {object} props
 * @param {'checking' | 'ok' | 'down'} props.apiStatus
 * @param {'light' | 'dark'} props.theme
 * @param {() => void} props.onToggleTheme
 * @param {'explore' | 'learn' | 'compare'} [props.mode]
 * @param {(mode: 'explore' | 'learn' | 'compare') => void} [props.onMode]
 * @param {boolean} [props.presenting]
 * @param {() => void} [props.onPresent]
 * @param {() => void} [props.onHelp]
 */
export default function TopBar({
  apiStatus,
  theme,
  onToggleTheme,
  mode = 'explore',
  onMode = () => {},
  presenting = false,
  onPresent = () => {},
  onHelp = () => {},
}) {
  const statusText = { checking: 'Connecting…', ok: 'Server connected', down: 'Server offline' };

  return (
    <header className="topbar">
      <h1 className="topbar-title">
        DB Anatomy <span className="topbar-tagline">Dissect a database, one query at a time</span>
      </h1>
      <div className="segmented topbar-mode" role="tablist" aria-label="Mode">
        {[
          ['explore', 'Explore'],
          ['learn', 'Learn'],
          ['compare', 'Compare'],
        ].map(([id, text]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="segment"
            aria-selected={mode === id}
            onClick={() => onMode(/** @type {'explore' | 'learn' | 'compare'} */ (id))}
          >
            {text}
          </button>
        ))}
      </div>
      <div className="topbar-actions">
        {/* role="status" makes screen readers announce changes */}
        <span className={`api-status api-status-${apiStatus}`} role="status">
          <span className="api-status-dot" aria-hidden="true" />
          {statusText[apiStatus]}
        </span>
        <button type="button" className="button topbar-chrome" onClick={onToggleTheme}>
          {theme === 'dark' ? 'Light theme' : 'Dark theme'}
        </button>
        <button
          type="button"
          className="button"
          aria-pressed={presenting}
          onClick={onPresent}
          title="Presentation mode (F)"
        >
          {presenting ? 'Exit presentation' : 'Present'}
        </button>
        <button
          type="button"
          className="button topbar-chrome"
          onClick={onHelp}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
        >
          ?
        </button>
      </div>
    </header>
  );
}
