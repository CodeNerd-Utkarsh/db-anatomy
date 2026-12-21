import { useEffect, useState } from 'react';
import { listScenarios, runScenario } from '../api.js';
import { highlight } from '../editor/highlight.js';
import CostBar from './CostBar.jsx';
import DataGrid from './DataGrid.jsx';
import DocumentView from './DocumentView.jsx';
import { EmptyState } from './Panel.jsx';
import PlanTree from './PlanTree.jsx';

const SIDES = /** @type {const} */ ([
  ['relational', 'Relational', 'SQL over tables', 'rows'],
  ['document', 'Document', 'MongoDB-style over JSON', 'documents'],
]);

/**
 * Compare mode (FR-CMP-2, FR-CMP-3): one task done both ways, side by side, on fresh copies of
 * the library sample (your files are never touched). Each side lists its queries with their
 * results and cost; each scenario ends with what it shows.
 */
export default function CompareView() {
  const [list, setList] = useState(/** @type {any[] | null} */ (null));
  const [picked, setPicked] = useState(/** @type {string | null} */ (null));
  const [outcome, setOutcome] = useState(/** @type {any} */ (null));
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const chosen = picked ?? list?.[0]?.id ?? null;

  useEffect(() => {
    listScenarios()
      .then(setList)
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!chosen) return;
    let live = true;
    runScenario(chosen)
      .then((o) => live && setOutcome(o))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [chosen]);

  const shown = outcome?.scenario.id === chosen ? outcome : null;
  const number = list ? list.findIndex((s) => s.id === chosen) + 1 : 0;

  return (
    <div className="compare">
      <nav className="compare-menu" aria-label="Compare scenarios">
        <h2 className="section-label">Scenarios</h2>
        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}
        <ol>
          {list?.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className="compare-pick"
                aria-current={s.id === chosen ? 'true' : undefined}
                onClick={() => setPicked(s.id)}
              >
                <span className="compare-pick-n">{i + 1}</span>
                <span>
                  {s.title}
                  <small>{s.task}</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
        <p className="docs-count">Each runs on a fresh copy of the library sample, so nothing is saved.</p>
      </nav>

      <main className="compare-main" aria-busy={!shown}>
        {!shown ? (
          <EmptyState title="Running both sides…" />
        ) : (
          <>
            <header className="compare-head">
              <h2>
                {number}. {shown.scenario.title}
              </h2>
              <p>{shown.scenario.task}</p>
            </header>
            <div className="compare-sides">
              {SIDES.map(([model, label, sub, unit]) => (
                <Side
                  key={model}
                  model={model}
                  label={label}
                  sub={sub}
                  unit={unit}
                  caption={shown.scenario[model].caption}
                  side={shown[model]}
                />
              ))}
            </div>
            <section className="compare-note" aria-labelledby="compare-note-title">
              <h3 id="compare-note-title">What this shows</h3>
              <p>{shown.scenario.note}</p>
            </section>
          </>
        )}
      </main>
    </div>
  );
}

function Side({ model, label, sub, unit, caption, side }) {
  const planned = side.steps.flatMap((s) => s.results ?? []).findLast((r) => r.plan);
  return (
    <section className={`compare-side compare-${model}`} aria-label={`${label}: ${sub}`}>
      <header className="compare-side-head">
        <h3>
          {label} <span className="docs-count">{sub}</span>
        </h3>
        <p className="compare-caption">{caption}</p>
        <p className="compare-total">
          <strong>{side.examined}</strong> {side.examined === 1 ? unit.slice(0, -1) : unit} examined →{' '}
          <strong>{side.returned}</strong> returned or written · {side.ms} ms
        </p>
      </header>
      <ol className="compare-steps">
        {side.steps.map((step, i) => (
          <li key={i} className="compare-step">
            {step.say && <p className="compare-say">{step.say}</p>}
            <pre className="compare-query">
              <code>
                {highlight(step.query, model).map((p, j) => (
                  <span key={j} className={p.type === 'plain' ? undefined : `tok tok-${p.type}`}>
                    {p.text}
                  </span>
                ))}
              </code>
            </pre>
            {step.error ? (
              <div className="notice notice-error" role="status">
                <p className="notice-title">
                  {step.error.constraint && <span className="notice-tag">{step.error.constraint}</span>}
                  {step.error.message}
                </p>
                {step.error.hint && <p className="notice-hint">Hint: {step.error.hint}</p>}
              </div>
            ) : (
              step.results.map((r, j) => <Result key={j} result={r} label={`${label} step ${i + 1}`} />)
            )}
          </li>
        ))}
      </ol>
      {planned && (
        <details className="compare-plan">
          <summary>Plan of the last read</summary>
          <PlanTree plan={planned.plan} stats={planned.stats?.nodes ?? {}} activeNode={null} />
        </details>
      )}
    </section>
  );
}

function Result({ result, label }) {
  return (
    <div className="compare-result">
      {result.message && <p className="compare-message">{result.message}</p>}
      {result.count !== undefined && <p className="compare-message">Count: {result.count}</p>}
      {result.stats && <CostBar stats={result.stats} write={Boolean(result.changes)} />}
      {result.rows && (
        <div className="compare-data">
          <DataGrid columns={result.columns} rows={result.rows} emptyText="No rows." label={label} />
        </div>
      )}
      {result.documents && (
        <div className="compare-data">
          <DocumentView documents={result.documents} label={label} expanded={result.documents.length <= 5} />
        </div>
      )}
    </div>
  );
}
