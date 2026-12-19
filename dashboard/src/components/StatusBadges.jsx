export function SeverityBadge({ severity }) {
  const styles = {
    Critical: 'bg-error text-white',
    High: 'bg-amber-600 text-white',
    Medium: 'bg-primary-tint text-on-surface border border-primary/40',
    Low: 'bg-surface-variant text-on-surface-variant',
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
        styles[severity] || styles.Medium
      }`}
    >
      {severity || 'Medium'}
    </span>
  );
}

export function BugStatusBadge({ status }) {
  const styles = {
    Open: 'bg-error-tint text-error border border-error/20',
    'In Progress': 'bg-amber-50 text-amber-800 border border-amber-200',
    'Ready for Retest': 'bg-blue-50 text-info border border-blue-200',
    'Verified / Closed': 'bg-green-50 text-success border border-green-200',
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
        styles[status] || styles.Open
      }`}
    >
      {status || 'Open'}
    </span>
  );
}

export function ClassificationBadge({ type }) {
  if (!type) return null;
  const isNew = type === 'New Bug';
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
        isNew ? 'bg-info text-white' : 'bg-surface-variant text-on-surface-variant'
      }`}
    >
      {type}
    </span>
  );
}

export function SignoffBadge({ status }) {
  const styles = {
    Approved: 'bg-success text-white',
    'Approved with Risks': 'bg-amber-500 text-white',
    Blocked: 'bg-error text-white',
    Pending: 'bg-surface-variant text-on-surface-variant',
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
        styles[status] || styles.Pending
      }`}
    >
      {status || 'Pending'}
    </span>
  );
}
