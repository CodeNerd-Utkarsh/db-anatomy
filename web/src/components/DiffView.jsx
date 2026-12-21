import { useState } from 'react';
import { diffRecord, recordLabel, summarize } from '../diff/diff.js';

const PAGE = 25; // changes shown at a time

/**
 * What the last run wrote (FR-VIS-6): one card per row or document, with each field's old and
 * new value. Updates show only the fields that changed (all of them on request); inserts show
 * every field as new; deletes every field as gone.
 *
 * @param {object} props
 * @param {import('../diff/diff.js').Change[]} props.changes
 */
export default function DiffView({ changes }) {
  const [limit, setLimit] = useState(PAGE);
  const [everything, setEverything] = useState(false);
  const counts = summarize(changes);
  const parts = [
    counts.insert && `${counts.insert} inserted`,
    counts.update && `${counts.update} updated`,
    counts.delete && `${counts.delete} deleted`,
  ].filter(Boolean);

  return (
    <div className="diff">
      <div className="diff-bar">
        <span>
          <strong>{parts.join(', ') || 'Nothing changed'}</strong>
          {counts.sources.length > 0 && <span className="docs-count"> in {counts.sources.join(', ')}</span>}
        </span>
        {counts.update > 0 && (
          <label className="diff-toggle">
            <input type="checkbox" checked={everything} onChange={(e) => setEverything(e.target.checked)} />{' '}
            Show unchanged fields
          </label>
        )}
      </div>
      <ol className="diff-list">
        {changes.slice(0, limit).map((change, i) => {
          const fields = diffRecord(change.before, change.after).filter(
            (f) => everything || change.kind !== 'update' || f.status !== 'same',
          );
          return (
            <li key={i} className={`diff-card diff-${change.kind}`}>
              <p className="diff-head">
                <span className={`diff-kind diff-kind-${change.kind}`}>{change.kind}</span>{' '}
                {recordLabel(change)}
              </p>
              <table className="diff-fields">
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">Before</th>
                    <th scope="col">After</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map((f) => (
                    <tr key={f.path} className={`diff-field diff-field-${f.status}`}>
                      <th scope="row">{f.path}</th>
                      <td className="diff-before">
                        {'before' in f ? <Value value={f.before} /> : <span className="diff-none">—</span>}
                      </td>
                      <td className="diff-arrow" aria-hidden="true">
                        {f.status === 'same' ? '' : '→'}
                      </td>
                      <td className="diff-after">
                        {'after' in f ? <Value value={f.after} /> : <span className="diff-none">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </li>
          );
        })}
      </ol>
      {changes.length > limit && (
        <button type="button" className="button docs-more" onClick={() => setLimit(limit + PAGE)}>
          Show {Math.min(PAGE, changes.length - limit)} more of {changes.length - limit}
        </button>
      )}
    </div>
  );
}

function Value({ value }) {
  if (value === null || value === undefined) return <span className="null">NULL</span>;
  if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>;
  return <code>{typeof value === 'string' ? JSON.stringify(value) : String(value)}</code>;
}
