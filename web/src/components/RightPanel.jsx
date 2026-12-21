import { useState } from 'react';
import Panel, { EmptyState } from './Panel.jsx';

// Each tab: what it is called, and what it shows until real data arrives.
const TABS = [
  { id: 'trace', label: 'Trace', empty: 'Step through what the engine did (issue #26).' },
  { id: 'plan', label: 'Plan', empty: 'The operator tree for the last query (issue #25).' },
  { id: 'index', label: 'Index', empty: 'How an index was used, or why not (issue #27).' },
];

/** Right column: how the query ran. Tabs follow the WAI-ARIA tabs pattern. */
export default function RightPanel() {
  const [active, setActive] = useState('trace');
  const tab = TABS.find((t) => t.id === active);

  return (
    <Panel title="Anatomy" className="right-panel">
      <div className="tabs" role="tablist" aria-label="Anatomy views">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={t.id === active}
            aria-controls={`tabpanel-${t.id}`}
            className="tab"
            onClick={() => setActive(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`tabpanel-${tab.id}`} aria-labelledby={`tab-${tab.id}`} className="tabpanel">
        <EmptyState title={`No ${tab.label.toLowerCase()} yet`}>{tab.empty}</EmptyState>
      </div>
    </Panel>
  );
}
