import { useEffect, useMemo, useState } from 'react';
import { lessonIndexApi, listLessons, loadLesson, runLessonStep } from '../api.js';
import { usePersistentState } from '../hooks/usePersistentState.js';
import { usePlayer, usePrefersReducedMotion } from '../hooks/usePlayer.js';
import EditorPane from './EditorPane.jsx';
import Markdown from './Markdown.jsx';
import Panel, { EmptyState } from './Panel.jsx';
import ResultsPane from './ResultsPane.jsx';
import RightPanel from './RightPanel.jsx';
import Shell from './Shell.jsx';

/**
 * Learn mode (FR-LRN): pick a lesson, read a step, run its prefilled query (or your edit of it)
 * and see whether the outcome is the one the step expects. Steps run in a sandbox on the
 * server (a fresh copy of the lesson's sample, earlier steps replayed), so nothing is saved.
 *
 * @param {{ topBar: React.ReactNode }} props
 */
export default function LessonMode({ topBar }) {
  const [lessons, setLessons] = useState(/** @type {any[] | null} */ (null));
  const [place, setPlace] = usePersistentState(
    'lesson.place',
    /** @type {{ id: string | null, step: number }} */ ({ id: null, step: 0 }),
  );
  const [lesson, setLesson] = useState(/** @type {any} */ (null));
  const [edits, setEdits] = usePersistentState('lesson.edits', /** @type {Record<string, string>} */ ({}));
  const [passed, setPassed] = usePersistentState(
    'lesson.passed',
    /** @type {Record<string, number[]>} */ ({}),
  );
  const [outcome, setOutcome] = useState(/** @type {any} */ (null)); // { key, … } for one step
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(/** @type {string | null} */ (null));

  useEffect(() => {
    listLessons()
      .then(setLessons)
      .catch((e) => setFailed(e.message));
  }, []);

  const id = place.id ?? lessons?.find((l) => !l.problem)?.id ?? null;
  useEffect(() => {
    if (!id) return;
    let live = true;
    loadLesson(id)
      .then((l) => live && setLesson(l))
      .catch((e) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [id]);

  const current = lesson?.id === id ? lesson : null;
  const n = current ? Math.min(place.step, current.steps.length - 1) : 0;
  const step = current?.steps[n] ?? null;
  const key = current ? `${current.id}:${n}` : '';
  const text = edits[key] ?? step?.query ?? '';
  const shown = outcome?.key === key ? outcome : null;
  const model = step?.model ?? current?.model ?? null; // a step may switch engine

  const go = (next) => setPlace({ id, step: Math.max(0, Math.min(next, (current?.steps.length ?? 1) - 1)) });

  async function run() {
    if (!current) return;
    setRunning(true);
    try {
      const result = await runLessonStep(current.id, n + 1, text);
      setOutcome({ key, ...result });
      if (result.check.pass) {
        const done = new Set(passed[current.id] ?? []);
        done.add(n);
        setPassed({ ...passed, [current.id]: [...done].sort((a, b) => a - b) });
      }
    } catch (e) {
      setOutcome({ key, error: { message: e.message }, check: null });
    } finally {
      setRunning(false);
    }
  }

  // The anatomy panel follows the last result with a plan, as in Explore.
  const withPlan = shown?.results?.findLast((r) => r.plan) ?? null;
  const trace = withPlan?.trace ?? null;
  const player = usePlayer(trace?.steps.length ?? 0, trace);
  const reducedMotion = usePrefersReducedMotion();
  const active = trace && player.index >= 0 ? trace.steps[player.index]?.node : null;
  const indexSource = useMemo(() => (current ? lessonIndexApi(current.id, n + 1) : null), [current, n]);

  const banner = shown?.check && step?.expect && (
    <div className={`notice lesson-check ${shown.check.pass ? 'notice-ok' : 'notice-warning'}`} role="status">
      <p className="notice-title">
        {shown.check.pass ? '✓ That’s the expected outcome.' : 'Not the expected outcome yet.'}
      </p>
      <ul className="lesson-check-lines">
        {shown.check.lines.map((l) => (
          <li key={l.fact} className={l.pass ? 'lesson-pass' : 'lesson-fail'}>
            <span aria-hidden="true">{l.pass ? '✓' : '✗'}</span> <strong>{l.fact}</strong>: expected {l.want}
            {!l.pass && <>, got {l.got}</>}
          </li>
        ))}
      </ul>
      {shown.check.pass && n < current.steps.length - 1 && (
        <button type="button" className="button button-primary" onClick={() => go(n + 1)}>
          Next step →
        </button>
      )}
    </div>
  );

  return (
    <Shell
      topBar={topBar}
      sidebar={
        <Panel title="Lessons" className="sidebar lesson-sidebar">
          {failed && (
            <p className="notice notice-error" role="alert">
              {failed}
            </p>
          )}
          {lessons === null && !failed && <EmptyState title="Loading the lessons…" />}
          {lessons?.length === 0 && (
            <EmptyState title="No lessons">Add a folder with a lesson.json to lessons/.</EmptyState>
          )}
          {id && !current && !failed && <EmptyState title="Loading the lesson…" />}
          <ol className="lesson-list">
            {lessons?.map((l) => {
              const done = passed[l.id]?.length ?? 0;
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    className="tree-item lesson-pick"
                    aria-current={l.id === id ? 'true' : undefined}
                    disabled={Boolean(l.problem)}
                    title={l.problem ?? l.summary}
                    onClick={() => setPlace({ id: l.id, step: 0 })}
                  >
                    <span className="lesson-title">{l.title}</span>
                    {!l.problem && (
                      <span className="tree-count" aria-label={`${done} of ${l.steps} steps done`}>
                        {done}/{l.steps}
                      </span>
                    )}
                  </button>
                  {l.problem && <p className="tree-missing">{l.problem}</p>}
                </li>
              );
            })}
          </ol>
          {current && (
            <section className="lesson-step" aria-labelledby="lesson-step-title">
              <p className="docs-count">
                {current.title} · step {n + 1} of {current.steps.length} · runs on a copy of{' '}
                {current.database}
              </p>
              <h2 id="lesson-step-title" className="lesson-step-title">
                {(passed[current.id] ?? []).includes(n) && <span className="lesson-pass">✓ </span>}
                {step.title}
              </h2>
              <Markdown source={step.text} />
              <nav className="lesson-nav" aria-label="Steps">
                <button type="button" className="button" disabled={n === 0} onClick={() => go(n - 1)}>
                  ← Back
                </button>
                <ol className="lesson-dots">
                  {current.steps.map((s, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        className={`lesson-dot${(passed[current.id] ?? []).includes(i) ? ' lesson-dot-done' : ''}`}
                        aria-current={i === n ? 'step' : undefined}
                        aria-label={`Step ${i + 1}: ${s.title}`}
                        onClick={() => go(i)}
                      />
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  className="button"
                  disabled={n === current.steps.length - 1}
                  onClick={() => go(n + 1)}
                >
                  Next →
                </button>
              </nav>
              {edits[key] !== undefined && edits[key] !== step.query && (
                <button
                  type="button"
                  className="button lesson-reset"
                  onClick={() => {
                    const rest = { ...edits };
                    delete rest[key];
                    setEdits(rest);
                  }}
                >
                  Put back the step’s query
                </button>
              )}
            </section>
          )}
        </Panel>
      }
      editor={
        <EditorPane
          sql={text}
          onChange={(value) => setEdits({ ...edits, [key]: value })}
          onRun={run}
          canRun={Boolean(current) && !running && text.trim() !== ''}
          running={running}
          database={current ? `lesson: ${current.title}` : null}
          model={model}
          schema={null}
          history={[]}
        />
      }
      results={
        <ResultsPane
          results={shown?.results ?? null}
          error={shown?.error ?? null}
          view={null}
          database={current?.database ?? null}
          banner={banner}
          emptyTitle={current ? 'Run the step’s query' : 'Pick a lesson'}
        />
      }
      panel={
        <RightPanel
          key={withPlan ? `plan-${key}` : `none-${key}`}
          plan={withPlan?.plan ?? null}
          nodeStats={withPlan?.stats?.nodes}
          activeNode={active}
          trace={trace}
          player={player}
          reducedMotion={reducedMotion}
          model={model}
          database={current?.database ?? null}
          result={withPlan}
          transaction={shown?.transaction ?? null}
          indexSource={indexSource}
        />
      }
    />
  );
}
