import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

/**
 * Reusable, accessible custom dropdown component using a Portal-positioned listbox
 * so menus never clip inside modals, drawers, or overflow-hidden containers.
 */
export default function CustomSelect({
  value,
  onChange,
  options = [],
  placeholder = 'Select…',
  disabled = false,
  className = '',
  ariaLabel,
  size = 'md',
}) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState(null);

  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const selectedOption = useMemo(
    () => options.find((opt) => String(opt.value) === String(value)) || null,
    [options, value]
  );

  const findNextEnabledIndex = useCallback(
    (startIdx, direction) => {
      if (options.length === 0) return -1;
      let idx = startIdx;
      for (let i = 0; i < options.length; i += 1) {
        idx = (idx + direction + options.length) % options.length;
        if (!options[idx]?.disabled) return idx;
      }
      return -1;
    },
    [options]
  );

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const gap = 4;
    const estimatedMaxHeight = 248; // ~max-h-60 + padding

    const spaceBelow = viewportHeight - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const openUpward = spaceBelow < Math.min(estimatedMaxHeight, 180) && spaceAbove > spaceBelow;

    const minWidth = Math.max(rect.width, size === 'sm' ? 140 : 168);
    const maxWidth = Math.min(viewportWidth - 16, Math.max(minWidth, 280));
    let left = rect.left;
    if (left + minWidth > viewportWidth - 8) {
      left = Math.max(8, viewportWidth - minWidth - 8);
    }

    if (openUpward) {
      setMenuStyle({
        position: 'fixed',
        bottom: `${viewportHeight - rect.top + gap}px`,
        left: `${left}px`,
        minWidth: `${minWidth}px`,
        maxWidth: `${maxWidth}px`,
      });
    } else {
      setMenuStyle({
        position: 'fixed',
        top: `${rect.bottom + gap}px`,
        left: `${left}px`,
        minWidth: `${minWidth}px`,
        maxWidth: `${maxWidth}px`,
      });
    }
  }, [size]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;

    function handleMouseDown(e) {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    }

    function handleWindowChange() {
      updatePosition();
    }

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('resize', handleWindowChange);
    window.addEventListener('scroll', handleWindowChange, true);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('resize', handleWindowChange);
      window.removeEventListener('scroll', handleWindowChange, true);
    };
  }, [open, updatePosition]);

  // Sync highlighted option when opening
  useEffect(() => {
    if (!open) {
      setHighlightedIndex(-1);
      return;
    }
    const selIdx = options.findIndex((opt) => String(opt.value) === String(value) && !opt.disabled);
    if (selIdx >= 0) {
      setHighlightedIndex(selIdx);
    } else {
      setHighlightedIndex(findNextEnabledIndex(-1, 1));
    }
  }, [open, options, value, findNextEnabledIndex]);

  // Scroll highlighted item into view inside the popover
  useEffect(() => {
    if (!open || highlightedIndex < 0 || !menuRef.current) return;
    const item = menuRef.current.querySelector(`[data-option-index="${highlightedIndex}"]`);
    if (item && typeof item.scrollIntoView === 'function') {
      item.scrollIntoView({ block: 'nearest' });
    }
  }, [open, highlightedIndex]);

  function selectOption(opt) {
    if (!opt || opt.disabled) return;
    onChange?.(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleKeyDown(e) {
    if (disabled) return;

    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
      return;
    }

    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => findNextEnabledIndex(prev, 1));
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setHighlightedIndex((prev) => findNextEnabledIndex(prev, -1));
      }
      return;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (highlightedIndex >= 0 && options[highlightedIndex]) {
        selectOption(options[highlightedIndex]);
      }
    }
  }

  const sizeClasses =
    size === 'sm'
      ? 'px-2.5 py-1.5 text-xs gap-2'
      : 'px-3 py-2 text-sm gap-2.5';

  const optionSizeClasses =
    size === 'sm'
      ? 'py-1.5 px-2.5 text-xs'
      : 'py-2 px-3 text-sm';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyDown}
        className={`inline-flex items-center justify-between rounded-lg border font-medium transition-all text-left select-none ${sizeClasses} ${
          disabled
            ? 'border-outline bg-surface-variant/60 text-muted cursor-not-allowed opacity-60'
            : open
            ? 'border-primary-hover bg-surface text-on-surface ring-2 ring-primary/25 shadow-2xs cursor-pointer'
            : 'border-outline-strong bg-surface-container hover:bg-surface text-on-surface focus:outline-none focus:border-primary-hover focus:ring-2 focus:ring-primary/25 cursor-pointer'
        } ${className}`}
      >
        <span className={`truncate ${selectedOption ? 'text-on-surface' : 'text-muted'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`shrink-0 text-muted transition-transform duration-200 ${
            size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'
          } ${open ? 'rotate-180 text-on-surface' : ''}`}
        />
      </button>

      {open &&
        menuStyle &&
        typeof document !== 'undefined' &&
        createPortal(
          <ul
            ref={menuRef}
            role="listbox"
            aria-label={ariaLabel || placeholder}
            style={menuStyle}
            onKeyDown={handleKeyDown}
            className="z-[70] rounded-lg border border-outline bg-surface-container shadow-lg py-1 max-h-60 overflow-y-auto focus:outline-none"
          >
            {options.length === 0 ? (
              <li className={`${optionSizeClasses} text-muted`}>No options</li>
            ) : (
              options.map((opt, idx) => {
                const isSelected = String(opt.value) === String(value);
                const isHighlighted = idx === highlightedIndex;
                return (
                  <li
                    key={String(opt.value)}
                    data-option-index={idx}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={Boolean(opt.disabled)}
                    onMouseEnter={() => {
                      if (!opt.disabled) setHighlightedIndex(idx);
                    }}
                    onMouseDown={(e) => {
                      // Prevent trigger blur before click fires
                      e.preventDefault();
                    }}
                    onClick={() => selectOption(opt)}
                    className={`flex items-center justify-between gap-2 transition-colors ${optionSizeClasses} ${
                      opt.disabled
                        ? 'text-muted opacity-45 cursor-not-allowed'
                        : isSelected
                        ? 'bg-primary-tint/85 text-on-surface font-semibold cursor-pointer'
                        : isHighlighted
                        ? 'bg-surface text-on-surface cursor-pointer'
                        : 'text-on-surface-variant hover:bg-surface hover:text-on-surface cursor-pointer'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isSelected && (
                      <Check
                        className={`shrink-0 text-amber-800 ${
                          size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'
                        }`}
                      />
                    )}
                  </li>
                );
              })
            )}
          </ul>,
          document.body
        )}
    </>
  );
}
