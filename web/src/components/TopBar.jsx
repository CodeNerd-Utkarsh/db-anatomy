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
        <Logo />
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
        <button
          type="button"
          className="button button-icon topbar-chrome"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Light theme' : 'Dark theme'}
          title={theme === 'dark' ? 'Light theme (T)' : 'Dark theme (T)'}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>
        <button
          type="button"
          className="button button-icon topbar-chrome"
          onClick={onHelp}
          aria-label="Keyboard shortcuts"
          title="Keyboard shortcuts (?)"
        >
          <KeyboardIcon />
        </button>
        <button
          type="button"
          className="button"
          aria-pressed={presenting}
          onClick={onPresent}
          title="Presentation mode (F)"
        >
          <PresentIcon />
          {presenting ? 'Exit presentation' : 'Present'}
        </button>
      </div>
    </header>
  );
}

// Small inline icons: no icon library, and they take the text colour.
const icon = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: /** @type {'round'} */ ('round'),
  strokeLinejoin: /** @type {'round'} */ ('round'),
  'aria-hidden': true,
  width: 16,
  height: 16,
};

function Logo() {
  return (
    <svg className="topbar-logo" viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="logo-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5b7cf0" />
          <stop offset="1" stopColor="#2340b0" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#logo-fill)" />
      <g fill="none" stroke="#fff" strokeWidth="2">
        <ellipse cx="16" cy="9.5" rx="7" ry="3" />
        <path d="M9 9.5v13c0 1.7 3.1 3 7 3s7-1.3 7-3v-13" />
        <path d="M9 16c0 1.7 3.1 3 7 3s7-1.3 7-3" strokeDasharray="2.2 2" />
      </g>
    </svg>
  );
}

function SunIcon() {
  return (
    <svg {...icon}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg {...icon}>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

function KeyboardIcon() {
  return (
    <svg {...icon}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h1M10.5 10h1M14.5 10h1M8 14h8" />
    </svg>
  );
}

function PresentIcon() {
  return (
    <svg {...icon}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M12 16v4M8 20h8" />
    </svg>
  );
}
