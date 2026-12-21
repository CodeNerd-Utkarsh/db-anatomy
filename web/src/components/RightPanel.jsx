import { useState } from 'react';
import { useShortcuts } from '../hooks/useShortcuts.js';
import Panel, { EmptyState } from './Panel.jsx';
import PlanTree from './PlanTree.jsx';
import IndexView from './IndexView.jsx';
import TracePlayer from './TracePlayer.jsx';
import TransactionView from './TransactionView.jsx';

const TABS = [
  {
    id: 'trace',
    label: 'Trace',
    empty: 'Run a query that reads data, then step through what the engine did.',
  },
  { id: 'plan', label: 'Plan', empty: 'Run a query that reads data to see its operator tree.' },
  { id: 'index', label: 'Index', empty: 'How an index was used, or why not (issue #27).' },
  { id: 'txn', label: 'Transaction', empty: '' },
];

/**
 * Right column: how the query ran. Tabs follow the WAI-ARIA tabs pattern.
 * @param {{ plan?: import('../plan/layout.js').PlanNode | null,
 *           nodeStats?: Record<string, import('./PlanTree.jsx').NodeStats>,
 *           activeNode?: string | null, trace?: any, player?: any, reducedMotion?: boolean,
 *           model?: 'relational' | 'document' | null, database?: string | null, result?: any,
 *           transaction?: any, onRunSql?: ((sql: string) => void) | null, running?: boolean,
 *           indexSource?: any }} props  onRunSql null: no Commit/Rollback buttons (lessons)
 */
export default function RightPanel({
  plan = null,
  nodeStats = {},
  activeNode = null,
  trace = null,
  player = null,
  reducedMotion = false,
  model = null,
  database = null,
  result = null,
  transaction = null,
  onRunSql = null,
  running = false,
  indexSource = null,
}) {
  const [active, setActive] = useState(plan ? 'plan' : transaction ? 'txn' : 'trace');
  // The selected node belongs to the plan it was picked in; a new query starts with none.
  const [pick, setPick] = useState({ plan: null, id: /** @type {string | null} */ (null) });
  const selected = pick.plan === plan ? pick.id : null;
  const tab = TABS.find((t) => t.id === active);

  // FR-UI-5: 1–4 pick a tab; [ ] P 0 drive the trace player.
  const has = Boolean(player && trace?.steps?.length);
  useShortcuts({
    'tab-trace': () => setActive('trace'),
    'tab-plan': () => setActive('plan'),
    'tab-index': () => setActive('index'),
    'tab-txn': () => setActive('txn'),
    step: has ? () => player.step() : null,
    'step-back': has ? () => player.back() : null,
    play: has ? () => (player.playing ? player.pause() : player.play()) : null,
    restart: has ? () => player.reset() : null,
  });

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
        {tab.id === 'txn' ? (
          <TransactionView transaction={transaction} onRun={onRunSql} busy={running} model={model} />
        ) : tab.id === 'index' ? (
          <IndexView
            model={model}
            database={database}
            result={result}
            reducedMotion={reducedMotion}
            source={indexSource}
          />
        ) : tab.id === 'trace' && trace && player ? (
          <>
            <TracePlayer trace={trace} player={player} reducedMotion={reducedMotion} />
            {/* The plan follows along under the controls, so both can be watched at once. */}
            <PlanTree plan={trace.plan} stats={trace.stats.nodes} activeNode={activeNode} />
          </>
        ) : tab.id === 'plan' && plan ? (
          <PlanTree
            plan={plan}
            stats={nodeStats}
            activeNode={activeNode}
            selected={selected}
            onSelect={(id) => setPick({ plan, id: id === selected ? null : id })}
          />
        ) : (
          <EmptyState title={`No ${tab.label.toLowerCase()} yet`}>{tab.empty}</EmptyState>
        )}
      </div>
    </Panel>
  );
}
