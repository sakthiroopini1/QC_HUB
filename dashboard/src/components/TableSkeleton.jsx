export default function TableSkeleton({ rows = 5, label = 'Loading…' }) {
  return (
    <div role="status" aria-live="polite" aria-label={label} className="qc-skeleton-list">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="qc-skeleton-row"
          style={{ '--d': `${i * 0.08}s` }}
          aria-hidden="true"
        >
          <span className="qc-skeleton-cell qc-skeleton-cell--sm" />
          <span className="qc-skeleton-cell qc-skeleton-cell--lg" />
          <span className="qc-skeleton-cell qc-skeleton-cell--md" />
          <span className="qc-skeleton-cell qc-skeleton-cell--sm" />
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}
