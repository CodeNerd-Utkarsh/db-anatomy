// Run a compare-mode scenario (FR-CMP-2): both sides on fresh copies of the library sample,
// step by step, with traces. An error is a result too (scenario 5 expects one), so it is
// returned in place, and the steps after it still run.

import { run as runDocument } from './document/execute.js';
import { run as runSql } from './relational/execute.js';
import { SCENARIOS } from '../samples/compare.js';
import { SAMPLES } from '../samples/index.js';

/**
 * @typedef {{ query: string, say?: string, results?: any[], error?: { message: string, hint?: string, constraint?: string } }} StepOutcome
 * @typedef {{ steps: StepOutcome[], examined: number, returned: number, ms: number }} SideOutcome
 */

/** Totals over a side's results, for the headline ("106 rows examined"). */
function totals(steps) {
  const stats = steps.flatMap((s) => s.results ?? []).flatMap((r) => (r.stats ? [r.stats] : []));
  return {
    examined: stats.reduce((n, s) => n + s.examined, 0),
    returned: stats.reduce((n, s) => n + s.returned, 0),
    ms: Math.round(stats.reduce((n, s) => n + s.ms, 0) * 100) / 100,
  };
}

/**
 * @param {string} id
 * @returns {null | { scenario: import('../samples/compare.js').Scenario, relational: SideOutcome, document: SideOutcome }}
 */
export function runScenario(id) {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) return null;
  const sample = SAMPLES.library();
  const db = { ...sample.document, name: 'library' };

  const side = (steps, runner) => {
    const out = steps.map((step) => {
      try {
        return { ...step, results: runner(step.query) };
      } catch (error) {
        return {
          ...step,
          error: { message: error.reason ?? error.message, hint: error.hint, constraint: error.constraint },
        };
      }
    });
    return { steps: out, ...totals(out) };
  };

  return {
    scenario,
    relational: side(scenario.relational.steps, (q) => runSql(sample.relational, q, { trace: true })),
    document: side(scenario.document.steps, (q) => runDocument(db, q, { trace: true })),
  };
}

/** The menu: id, title and task of each scenario. */
export const scenarioList = () => SCENARIOS.map(({ id, title, task }) => ({ id, title, task }));
