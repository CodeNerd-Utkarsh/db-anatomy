import { useState } from 'react';
import Panel, { EmptyState } from './Panel.jsx';

const TABS = [
  { id: 'trace', label: 'Trace', empty: 'Step through what the engine did (issue #26).' },
  { id: 'plan', label: 'Plan', empty: 'Run a SELECT to see its operator tree.' },
  { id: 'index', label: 'Index', empty: 'How an index was used, or why not (issue #27).' },
];

/**
 * Right column: how the query ran. Tabs follow the WAI-ARIA tabs pattern.
 * @param {{ plan?: { id: string, op: string, detail: string, children: any[] } | null,
 *           nodeStats?: Record<string, { rowsIn: number, rowsOut: number, comparisons?: number, seek?: { path: string[], leaves: string[] } }> }} props
 */
export default function RightPanel({ plan = null, nodeStats = {} }) {
  const [active, setActive] = useState(plan ? 'plan' : 'trace');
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
        {tab.id === 'plan' && plan ? (
          <ol className="plan">
            <PlanNode node={plan} stats={nodeStats} />
          </ol>
        ) : (
          <EmptyState title={`No ${tab.label.toLowerCase()} yet`}>{tab.empty}</EmptyState>
        )}
      </div>
    </Panel>
  );
}

/** One operator and, nested under it, the operators that feed it. The full plan view is issue #25. */
function PlanNode({ node, stats }) {
  const s = stats[node.id];
  return (
    <li className="plan-node">
      <div className="plan-op">
        <span className="plan-name">{node.op}</span>
        {s && (
          <span className="plan-rows" title="rows in → rows out">
            {s.rowsIn} → {s.rowsOut}
          </span>
        )}
      </div>
      <div className="plan-detail">{node.detail}</div>
      {s?.comparisons !== undefined && <div className="plan-work">{s.comparisons} comparisons</div>}
      {s?.seek && (
        <div className="plan-work">
          B+ tree: {s.seek.path.length} levels down, {s.seek.leaves.length} leaf
          {s.seek.leaves.length === 1 ? '' : 's'} read
        </div>
      )}
      {node.children.length > 0 && (
        <ol className="plan">
          {node.children.map((child) => (
            <PlanNode key={child.id} node={child} stats={stats} />
          ))}
        </ol>
      )}
    </li>
  );
}
