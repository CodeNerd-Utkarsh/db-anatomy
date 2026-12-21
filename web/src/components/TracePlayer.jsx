import { useMemo } from 'react';
import { SPEEDS } from '../hooks/usePlayer.js';
import { describeStep } from '../trace/steps.js';

const LOG = 6; // recent steps listed under the current one

/**
 * Controls for replaying a trace (FR-VIS-3): back, play/pause, step, speed and a scrubber,
 * the current step in words, and the few steps before it. The plan tree and the source grid
 * follow the same position.
 *
 * Keyboard: the buttons are ordinary buttons; ← and → on the scrubber move one step.
 *
 * @param {object} props
 * @param {import('../trace/steps.js').Trace} props.trace
 * @param {ReturnType<typeof import('../hooks/usePlayer.js').usePlayer>} props.player
 * @param {boolean} props.reducedMotion
 */
export default function TracePlayer({ trace, player, reducedMotion }) {
  const { steps, truncated, stats } = trace;
  const nodes = useMemo(() => {
    const map = new Map();
    const walk = (n) => {
      map.set(n.id, n);
      n.children.forEach(walk);
    };
    walk(trace.plan);
    return map;
  }, [trace]);
  const { index, playing } = player;
  const current = index >= 0 ? steps[index] : null;
  const atEnd = index >= steps.length - 1;
  const recent = [];
  for (let i = index - 1; i >= Math.max(0, index - LOG); i--) recent.push(i);

  return (
    <div className="player">
      {truncated && (
        <p className="notice notice-warning player-notice" role="note">
          Showing the first {steps.length.toLocaleString()} steps only. The query itself ran to the end:{' '}
          {stats.returned} returned, {stats.examined} examined.
        </p>
      )}

      <div className="player-controls" role="group" aria-label="Step player">
        <button
          type="button"
          className="button"
          onClick={player.reset}
          disabled={index < 0}
          title="Back to the start"
        >
          ⏮<span className="sr-only">Back to the start</span>
        </button>
        <button
          type="button"
          className="button"
          onClick={player.back}
          disabled={index < 0}
          title="Previous step"
        >
          ◀<span className="sr-only">Previous step</span>
        </button>
        <button
          type="button"
          className="button button-primary player-play"
          onClick={playing ? player.pause : player.play}
          disabled={steps.length === 0}
        >
          {playing ? 'Pause' : atEnd && index >= 0 ? 'Replay' : 'Play'}
        </button>
        <button type="button" className="button" onClick={player.step} disabled={atEnd} title="Next step">
          ▶<span className="sr-only">Next step</span>
        </button>
        <label className="player-speed">
          <span className="sr-only">Speed</span>
          <select value={player.speed} onChange={(e) => player.setSpeed(Number(e.target.value))}>
            {SPEEDS.map((s, i) => (
              <option key={s.label} value={i}>
                {s.label} ({s.perSecond}/s)
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="player-scrub">
        <span className="sr-only">Step</span>
        <input
          type="range"
          min={-1}
          max={steps.length - 1}
          value={index}
          onChange={(e) => player.seek(Number(e.target.value))}
          aria-valuetext={
            current
              ? `Step ${index + 1} of ${steps.length}: ${describeStep(current, nodes)}`
              : 'Before the first step'
          }
        />
        <span className="player-count">
          {index + 1} / {steps.length}
        </span>
      </label>

      <div className="player-now" aria-live={playing ? 'off' : 'polite'}>
        {current ? (
          <>
            <span className={`player-kind player-kind-${current.kind}`}>{current.kind}</span>
            <span className="player-node">{current.node}</span> {describeStep(current, nodes)}
          </>
        ) : (
          <span className="player-hint">
            Press Play or ▶ to replay what the engine did, one row at a time.
            {reducedMotion && ' Reduced motion is on: steps change without animation.'}
          </span>
        )}
      </div>

      {recent.length > 0 && (
        <ol className="player-log" aria-label="Previous steps">
          {recent.map((i) => (
            <li key={i}>
              <button type="button" className="player-log-item" onClick={() => player.seek(i)}>
                <span className="player-log-n">{i + 1}</span>
                <span className={`player-kind player-kind-${steps[i].kind}`}>{steps[i].kind}</span>
                {describeStep(steps[i], nodes)}
              </button>
            </li>
          ))}
        </ol>
      )}

      <p className="player-legend">
        <span className="legend legend-read">read</span>
        <span className="legend legend-emit">passed on</span>
        <span className="legend legend-discard">dropped</span>
        <span className="legend legend-current">current</span>
      </p>
    </div>
  );
}
