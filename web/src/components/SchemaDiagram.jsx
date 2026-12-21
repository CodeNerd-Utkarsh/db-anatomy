import { useId, useMemo, useState } from 'react';
import { BOX, layoutDiagram, rowY } from '../diagram/layout.js';
import { documentModel, relationalModel } from '../diagram/model.js';

/**
 * The open database as a diagram (FR-VIS-4). Relational: tables and foreign-key arrows, with a
 * crow's foot at the "many" end. Document: collections, embedded objects and arrays drawn
 * inside their collection, references drawn as dashed arrows to the other collection's _id.
 * Click a table or collection to open it. Hovering (or focusing) one lights up its links and
 * the boxes they reach, and dims the rest, so a busy schema reads one table at a time.
 *
 * @param {object} props
 * @param {'relational' | 'document'} props.model
 * @param {any} props.db
 * @param {(name: string) => void} [props.onOpen]
 */
export default function SchemaDiagram({ model, db, onOpen = () => {} }) {
  const diagram = useMemo(
    () => (model === 'document' ? documentModel(db.collections) : relationalModel(db)),
    [model, db],
  );
  const layout = useMemo(() => layoutDiagram(diagram), [diagram]);
  const boxes = new Map(diagram.boxes.map((b) => [b.id, b]));
  const [hover, setHover] = useState(/** @type {string | null} */ (null));
  const clipBase = `dclip${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const touches = (link, id) => link.from.box === id || link.to.box === id;
  const near = new Set(
    hover
      ? [hover, ...diagram.links.filter((l) => touches(l, hover)).flatMap((l) => [l.from.box, l.to.box])]
      : [],
  );

  const links = diagram.links.flatMap((link, i) => {
    const from = layout.positions.get(link.from.box);
    const to = layout.positions.get(link.to.box);
    const fromRow = boxes.get(link.from.box).rows.findIndex((r) => r.key === link.from.row);
    const toRow = boxes.get(link.to.box).rows.findIndex((r) => r.key === link.to.row);
    if (!from || !to || fromRow < 0) return [];
    const y1 = rowY(from, fromRow);
    const y2 = rowY(to, Math.max(0, toRow));
    let d;
    let x1;
    let x2;
    if (link.from.box === link.to.box) {
      // A table pointing at itself: a loop out of its right side.
      x1 = from.x + from.width;
      x2 = x1;
      d = `M ${x1} ${y1} C ${x1 + 50} ${y1}, ${x2 + 50} ${y2}, ${x2} ${y2}`;
    } else {
      const rightward = to.x > from.x;
      x1 = rightward ? from.x + from.width : from.x;
      x2 = rightward ? to.x : to.x + to.width;
      const bend = Math.max(40, Math.abs(x2 - x1) / 2) * (rightward ? 1 : -1);
      d = `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
    }
    return [{ key: i, link, d, x1, y1, x2, y2 }];
  });

  return (
    <div className="diagram">
      <p className="diagram-legend">
        {model === 'relational' ? (
          <>
            <span className="legend-fk">
              ─<span aria-hidden="true">&lt;</span>
            </span>{' '}
            foreign key: many rows here point at one row there.
          </>
        ) : (
          <>
            <span className="legend-embed">▌</span> embedded: stored inside the document ·{' '}
            <span className="legend-ref">┄▸</span> reference: an _id joined with $lookup (inferred from the
            data)
          </>
        )}
      </p>
      <div className={hover ? 'diagram-canvas diagram-focused' : 'diagram-canvas'}>
        <svg width={layout.width} height={layout.height} role="img" aria-label={describe(diagram, model)}>
          <defs>
            {/* crow's foot: the "many" end of a foreign key */}
            <marker
              id="many"
              viewBox="0 0 12 12"
              refX="11"
              refY="6"
              markerWidth="12"
              markerHeight="12"
              orient="auto-start-reverse"
            >
              <path d="M 0 6 L 11 1 M 0 6 L 11 6 M 0 6 L 11 11" className="diagram-marker" />
            </marker>
            <marker
              id="one"
              viewBox="0 0 12 12"
              refX="11"
              refY="6"
              markerWidth="12"
              markerHeight="12"
              orient="auto"
            >
              <path d="M 6 1 L 6 11" className="diagram-marker" />
            </marker>
            <marker
              id="arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="8"
              markerHeight="8"
              orient="auto"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="diagram-arrow" />
            </marker>
          </defs>

          {links.map(({ key, link, d }) => (
            <path
              key={key}
              d={d}
              className={`diagram-link diagram-link-${link.kind}${hover && touches(link, hover) ? ' is-lit' : ''}`}
              markerStart={link.kind === 'fk' ? 'url(#many)' : undefined}
              markerEnd={link.kind === 'fk' ? 'url(#one)' : 'url(#arrow)'}
            >
              <title>
                {`${link.from.box}.${link.from.row} → ${link.to.box}.${link.to.row}`}
                {link.kind === 'ref' && link.many ? ' (several per document)' : ''}
              </title>
            </path>
          ))}

          {diagram.boxes.map((box, index) => {
            const pos = layout.positions.get(box.id);
            const clipId = `${clipBase}-${index}`;
            return (
              <g
                key={box.id}
                className={`diagram-box diagram-box-${model}${near.has(box.id) ? ' is-lit' : ''}`}
                style={/** @type {React.CSSProperties} */ ({ '--i': index })}
                transform={`translate(${pos.x}, ${pos.y})`}
                onMouseEnter={() => setHover(box.id)}
                onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(box.id)}
                onBlur={() => setHover(null)}
                role="button"
                tabIndex={0}
                aria-label={`Open ${box.title}, ${box.subtitle}`}
                onClick={() => onOpen(box.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpen(box.id);
                  }
                }}
              >
                <clipPath id={clipId}>
                  <rect width={pos.width} height={pos.height} rx={8} />
                </clipPath>
                <rect className="diagram-box-bg" width={pos.width} height={pos.height} rx={8} />
                <g clipPath={`url(#${clipId})`}>
                  <rect className="diagram-box-head" width={pos.width} height={BOX.header - 6} />
                  <rect className="diagram-box-stripe" width={pos.width} height={3} />
                </g>
                <line
                  className="diagram-box-rule"
                  x1={0}
                  x2={pos.width}
                  y1={BOX.header - 6}
                  y2={BOX.header - 6}
                />
                <text className="diagram-title" x={10} y={19}>
                  {box.title}
                </text>
                <text className="diagram-subtitle" x={pos.width - 10} y={19} textAnchor="end">
                  {box.subtitle}
                </text>
                {box.rows.map((row, i) => {
                  const y = BOX.header + i * BOX.row;
                  const indent = 10 + row.depth * 14;
                  return (
                    <g
                      key={row.key}
                      className={row.depth > 0 ? 'diagram-row diagram-row-nested' : 'diagram-row'}
                    >
                      <rect className="diagram-row-bg" x={1} y={y} width={pos.width - 2} height={BOX.row} />
                      {(row.depth > 0 || row.embedded) && (
                        <rect
                          className="diagram-embed-bar"
                          x={indent - 8}
                          y={y + 2}
                          width={3}
                          height={BOX.row - 4}
                        />
                      )}
                      <text
                        x={indent}
                        y={y + 14}
                        className={row.pk ? 'diagram-col diagram-col-pk' : 'diagram-col'}
                      >
                        {clip(row.label, 20 - row.depth * 2)}
                      </text>
                      <text x={pos.width - 10} y={y + 14} textAnchor="end" className="diagram-type">
                        {row.pk && <tspan className="diagram-badge">PK </tspan>}
                        {row.fk && <tspan className="diagram-badge diagram-badge-fk">FK </tspan>}
                        {clip(row.type, 14)}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** A text version of the diagram for screen readers. */
function describe(diagram, model) {
  const links = diagram.links.map(
    (l) => `${l.from.box}.${l.from.row} ${model === 'document' ? 'references' : 'points at'} ${l.to.box}`,
  );
  return `${diagram.boxes.length} ${model === 'document' ? 'collections' : 'tables'}: ${diagram.boxes.map((b) => b.title).join(', ')}. ${links.join('; ')}.`;
}
