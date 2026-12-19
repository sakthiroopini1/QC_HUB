import { useEffect, useState } from 'react';
import { X, Image as ImageIcon } from 'lucide-react';
import { getSignedScreenshotUrl } from '../lib/supabase';

export default function ScreenshotModal({ open, onClose, title, subtitle, storagePath }) {
  const [signedUrl, setSignedUrl] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !storagePath) {
      setSignedUrl(null);
      return;
    }
    let active = true;
    setLoading(true);
    getSignedScreenshotUrl(storagePath, 120).then((url) => {
      if (active) {
        setSignedUrl(url);
        setLoading(false);
      }
    });
    return () => {
      active = false;
    };
  }, [open, storagePath]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <div className="w-full max-w-3xl bg-surface-container border border-outline rounded-2xl p-6 shadow-2xl max-h-[90vh] flex flex-col gap-4">
        <div className="flex items-start justify-between border-b border-outline pb-3">
          <div>
            <h3 className="font-headline text-lg font-bold text-on-surface">{title || 'Screenshot'}</h3>
            {subtitle && <p className="text-xs text-muted mt-0.5 font-mono">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close screenshot modal"
            className="p-1.5 rounded-lg text-muted hover:text-on-surface hover:bg-surface-variant cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-auto bg-surface-variant rounded-xl border border-outline flex items-center justify-center min-h-[260px] p-4">
          {loading ? (
            <p className="text-sm text-muted">Generating secure signed URL…</p>
          ) : signedUrl ? (
            <img
              src={signedUrl}
              alt={title || 'Failure screenshot'}
              loading="lazy"
              className="max-w-full max-h-[65vh] rounded-lg object-contain"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-muted">
              <ImageIcon className="w-8 h-8" />
              <p className="text-sm">No screenshot available for this item.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
