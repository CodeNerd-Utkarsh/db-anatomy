import { useEffect, useMemo, useState } from 'react';
import { shapeOf } from '../../../engine/document/shape.js';
import { EmptyState } from './Panel.jsx';

const PAGE = 50; // documents shown at a time; "Show more" adds another page

/**
 * Documents of a collection (or a query result) in three views (FR-VIS-1, FR-DOC-7):
 * Tree (collapsible, with shape differences marked), raw JSON, and the inferred Shape.
 *
 * @param {object} props
 * @param {Record<string, any>[]} props.documents
 * @param {string} props.label  e.g. "books" or "Query result"
 * @param {Set<unknown>} [props.highlight]  _ids of documents just written
 * @param {Map<unknown, string>} [props.marks]  extra class per _id (the step player's states)
 * @param {unknown} [props.focus]  _id of a document to keep in view (the player's current one)
 * @param {boolean} [props.expanded]  start with each document unfolded (for short results)
 */
export default function DocumentView({
  documents,
  label,
  highlight = new Set(),
  marks = null,
  focus = undefined,
  expanded = false,
}) {
  const [mode, setMode] = useState(/** @type {'tree' | 'json' | 'shape'} */ ('tree'));
  const [limit, setLimit] = useState(PAGE);
  const shape = useMemo(() => shapeOf(documents), [documents]);
  const byPath = useMemo(() => new Map(shape.fields.map((f) => [f.path, f])), [shape]);
  // Show enough pages to include the focused document, and scroll to it.
  const focusIndex = focus === undefined ? -1 : documents.findIndex((d) => d._id === focus);
  const pages = Math.max(limit, Math.ceil((focusIndex + 1) / PAGE) * PAGE);
  const shown = documents.slice(0, pages);
  useEffect(() => {
    if (focusIndex >= 0) document.getElementById(`doc-${focusIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [focusIndex, mode]);

  return (
    <div className="docs">
      <div className="docs-bar">
        <div className="segmented" role="tablist" aria-label={`How to show ${label}`}>
          {[
            ['tree', 'Tree'],
            ['json', 'JSON'],
            ['shape', 'Shape'],
          ].map(([id, name]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={mode === id}
              className="segment"
              onClick={() => setMode(/** @type {any} */ (id))}
            >
              {name}
            </button>
          ))}
        </div>
        <span className="docs-count">
          {documents.length} document{documents.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="docs-body" role="tabpanel" aria-label={`${label}: ${mode}`}>
        {documents.length === 0 && <EmptyState title="No documents" />}
        {mode === 'tree' && (
          <ol className="doc-list">
            {shown.map((doc, i) => (
              <li
                key={i}
                id={`doc-${i}`}
                aria-current={i === focusIndex ? 'true' : undefined}
                className={[
                  'doc',
                  highlight.has(doc._id) && 'doc-changed',
                  marks?.get(doc._id),
                  i === focusIndex && 'row-current',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <Node name={null} value={doc} path="" byPath={byPath} depth={0} expanded={expanded} />
              </li>
            ))}
          </ol>
        )}
        {mode === 'json' && <pre className="doc-json">{JSON.stringify(shown, null, 2)}</pre>}
        {mode === 'shape' && <ShapeTable shape={shape} />}
        {mode !== 'shape' && documents.length > pages && (
          <button type="button" className="button docs-more" onClick={() => setLimit(pages + PAGE)}>
            Show {Math.min(PAGE, documents.length - pages)} more of {documents.length - pages}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * One field (or the whole document when name is null). Objects and arrays fold open and closed.
 * A field missing from some documents is marked "optional"; one holding several types is "mixed".
 */
function Node({ name, value, path, byPath, depth, expanded = false }) {
  const field = path ? byPath.get(path) : null;
  // Optional means "missing where its parent exists": address.city is not optional just because
  // some documents have no address at all.
  const parent = field && parentPath(path) !== path ? byPath.get(parentPath(path)) : null;
  const among = parent ? parent.present : (byPath.get('_id')?.present ?? field?.present);
  const marks = field && (
    <>
      {field.present < among && (
        <span
          className="shape-mark shape-optional"
          title={`In ${field.present} of ${among} ${parent ? `documents that have ${parent.path}` : 'documents'}`}
        >
          {Math.round((field.present / among) * 100)}%
        </span>
      )}
      {field.mixed && (
        <span className="shape-mark shape-mixed" title={`Types seen here: ${describeTypes(field.types)}`}>
          mixed
        </span>
      )}
    </>
  );
  const key = name !== null && <span className="doc-key">{name}</span>;
  const childPath = (k, isArray) => (isArray ? `${path}[]` : path ? `${path}.${k}` : k);

  if (value !== null && typeof value === 'object') {
    const isArray = Array.isArray(value);
    const entries = isArray ? value.map((v, i) => [String(i), v]) : Object.entries(value);
    const summary =
      name === null ? (
        <>
          <span className="doc-key">_id</span> <Scalar value={value._id} />
          <span className="doc-meta"> · {entries.length} fields</span>
        </>
      ) : (
        <>
          {key}
          {marks}
          <span className="doc-meta">{isArray ? ` [${entries.length}]` : ` {${entries.length}}`}</span>
        </>
      );
    return (
      <details open={depth === 0 ? expanded : depth < 2} className="doc-node">
        <summary>{summary}</summary>
        <ul className="doc-fields">
          {entries.map(([k, v]) => (
            <li key={k}>
              <Node
                name={isArray ? `${k}` : k}
                value={v}
                path={childPath(k, isArray)}
                byPath={byPath}
                depth={depth + 1}
              />
            </li>
          ))}
        </ul>
      </details>
    );
  }
  return (
    <span className="doc-leaf">
      {key}
      {marks}
      <span className="doc-colon">: </span>
      <Scalar value={value} />
    </span>
  );
}

function Scalar({ value }) {
  if (value === null) return <span className="null">null</span>;
  return (
    <span className={`doc-value doc-${typeof value}`}>
      {typeof value === 'string' ? JSON.stringify(value) : String(value)}
    </span>
  );
}

/** The Shape view: every field path, its types and how common it is. */
function ShapeTable({ shape }) {
  if (shape.fields.length === 0) return null;
  return (
    <table className="shape-table">
      <thead>
        <tr>
          <th scope="col">Field</th>
          <th scope="col">Types</th>
          <th scope="col">In documents</th>
        </tr>
      </thead>
      <tbody>
        {shape.fields.map((f) => (
          <tr key={f.path} className={f.mixed ? 'shape-row-mixed' : undefined}>
            <td className="doc-key">{f.path}</td>
            <td>
              {describeTypes(f.types)}
              {f.mixed && <span className="shape-mark shape-mixed">mixed</span>}
            </td>
            <td>
              <span className="shape-bar" aria-hidden="true">
                <span style={{ width: `${f.percent}%` }} />
              </span>
              {f.percent}% <span className="doc-meta">({f.present})</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** address.city → address, items[].qty → items[], items[] → items, title → '' */
const parentPath = (path) => path.replace(/(\.[^.[\]]+|\[\])$/, '');

const describeTypes = (types) =>
  Object.entries(types)
    .map(([t, n]) => `${t} ${n}`)
    .join(', ');
