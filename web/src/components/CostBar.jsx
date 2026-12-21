/**
 * What a query cost (FR-VIS-6), the same for both engines and for reads and writes:
 * how many rows it examined against how many it returned (or wrote), the index it used,
 * and the time. The bar shows the share of examined rows that were useful.
 *
 * @param {object} props
 * @param {{ examined: number, returned: number, indexUsed: string | null, ms: number }} props.stats
 * @param {boolean} [props.write]  a write: "changed" instead of "returned"
 * @param {string} [props.label]   e.g. "Statement 2"
 */
export default function CostBar({ stats, write = false, label }) {
  const { examined, returned, indexUsed, ms } = stats;
  const useful = examined === 0 ? 1 : Math.min(1, returned / examined);
  const verb = write ? 'changed' : 'returned';
  const title =
    examined === 0
      ? 'Nothing had to be examined'
      : `${Math.round(useful * 100)}% of the examined ${examined === 1 ? 'row was' : 'rows were'} ${verb}`;
  return (
    <p className="cost" role="status">
      {label && <span className="cost-label">{label}</span>}
      <span className="cost-meter" title={title} aria-hidden="true">
        <span style={{ width: `${Math.max(2, useful * 100)}%` }} />
      </span>
      <span>
        <strong>{examined}</strong> examined → <strong>{returned}</strong> {verb}
      </span>
      <span className={indexUsed ? 'cost-index' : 'cost-noindex'}>
        {indexUsed ? `index ${indexUsed}` : 'no index'}
      </span>
      <span className="cost-ms">{ms} ms</span>
    </p>
  );
}
