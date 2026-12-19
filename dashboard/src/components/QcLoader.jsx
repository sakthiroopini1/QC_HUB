import { useDelayedLoading } from '../hooks/useDelayedLoading';

const ROWS = [
  { delay: '0s', width: '78%' },
  { delay: '0.25s', width: '92%' },
  { delay: '0.5s', width: '64%' },
];

export default function QcLoader({
  label = 'Loading…',
  fullScreen = false,
  delayMs = 200,
}) {
  const visible = useDelayedLoading(true, { delayMs, minVisibleMs: 400 });

  return (
    <div
      role="status"
      aria-live="polite"
      className={`qc-loader ${fullScreen ? 'qc-loader--fullscreen' : ''}`}
    >
      {visible ? (
        <>
          <div className="qc-rows" aria-hidden="true">
            {ROWS.map((row, idx) => (
              <div key={idx} className="qc-row" style={{ '--d': row.delay }}>
                <span className="qc-box">
                  <svg viewBox="0 0 16 16" fill="none" className="qc-tick">
                    <path
                      d="M3.5 8.5L6.5 11.5L12.5 4.5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="qc-line" style={{ width: row.width }} />
              </div>
            ))}
          </div>
          <p className="qc-label">{label}</p>
        </>
      ) : (
        <span className="sr-only">{label}</span>
      )}
    </div>
  );
}
