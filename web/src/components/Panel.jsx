/**
 * A titled box. Every area of the shell is a Panel, so they all look the same.
 *
 * @param {object} props
 * @param {string} props.title
 * @param {React.ReactNode} [props.actions]  small controls shown on the right of the header
 * @param {React.ReactNode} props.children
 * @param {string} [props.className]
 */
export default function Panel({ title, actions, children, className = '' }) {
  return (
    <section className={`panel ${className}`} aria-label={title}>
      <header className="panel-header">
        <h2 className="panel-title">{title}</h2>
        {actions}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}

/**
 * What a panel shows when it has nothing yet (FR-UI-6: no blank screens).
 *
 * @param {{ title: string, children?: React.ReactNode }} props
 */
export function EmptyState({ title, children }) {
  return (
    <div className="empty-state">
      <p className="empty-state-title">{title}</p>
      {children && <p className="empty-state-hint">{children}</p>}
    </div>
  );
}
