import { useMemo } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import CustomSelect from './CustomSelect';

function buildPageNumbers(currentPage, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = [1];
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);

  if (start > 2) pages.push('ellipsis-left');
  for (let p = start; p <= end; p += 1) pages.push(p);
  if (end < totalPages - 1) pages.push('ellipsis-right');

  pages.push(totalPages);
  return pages;
}

/**
 * Reusable pagination footer matching the QC Hub warm cream/white design system.
 * Uses CustomSelect for the "Rows per page" selector (zero native <select>).
 */
export default function Pagination({
  currentPage = 1,
  totalItems = 0,
  pageSize = 20,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 50, 100],
  itemLabel = 'items',
}) {
  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startItem = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endItem = totalItems === 0 ? 0 : Math.min(totalItems, safePage * pageSize);

  const pageNumbers = useMemo(
    () => buildPageNumbers(safePage, totalPages),
    [safePage, totalPages]
  );

  const sizeSelectOptions = useMemo(
    () => pageSizeOptions.map((n) => ({ value: String(n), label: String(n) })),
    [pageSizeOptions]
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-outline text-xs text-muted bg-surface-container">
      {/* Left: Showing range */}
      <div className="tabular-nums whitespace-nowrap">
        {totalItems === 0 ? (
          <span>Showing 0 {itemLabel}</span>
        ) : (
          <span>
            Showing <strong className="text-on-surface font-semibold">{startItem}–{endItem}</strong>{' '}
            of <strong className="text-on-surface font-semibold">{totalItems}</strong> {itemLabel}
          </span>
        )}
      </div>

      {/* Right: Rows per page + Page controls */}
      <div className="flex flex-wrap items-center gap-3">
        {onPageSizeChange && (
          <div className="inline-flex items-center gap-2 whitespace-nowrap">
            <span className="text-muted">Rows per page</span>
            <CustomSelect
              size="sm"
              ariaLabel="Rows per page"
              value={String(pageSize)}
              onChange={(val) => onPageSizeChange(Number(val))}
              options={sizeSelectOptions}
              className="min-w-[70px]"
            />
          </div>
        )}

        {totalItems > 0 && (
          <nav aria-label="Pagination" className="inline-flex items-center gap-1">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange?.(safePage - 1)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-outline bg-surface-container hover:bg-surface-variant text-on-surface-variant font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Previous</span>
            </button>

            <div className="inline-flex items-center gap-1 px-0.5 tabular-nums">
              {pageNumbers.map((item) =>
                typeof item === 'string' ? (
                  <span key={item} className="px-1.5 text-muted select-none">
                    …
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    aria-current={item === safePage ? 'page' : undefined}
                    onClick={() => onPageChange?.(item)}
                    className={`min-w-[30px] h-[30px] px-2 rounded-lg text-xs transition-colors cursor-pointer ${
                      item === safePage
                        ? 'bg-primary text-on-primary font-bold shadow-2xs border border-primary-hover/40'
                        : 'border border-outline bg-surface-container hover:bg-surface-variant text-on-surface-variant font-medium'
                    }`}
                  >
                    {item}
                  </button>
                )
              )}
            </div>

            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange?.(safePage + 1)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-outline bg-surface-container hover:bg-surface-variant text-on-surface-variant font-medium disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <span className="hidden sm:inline">Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </nav>
        )}
      </div>
    </div>
  );
}
