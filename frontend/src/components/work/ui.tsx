'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import {
  Person,
  STATE_COLOR,
  TYPE_COLOR,
  WorkItemState,
  WorkItemType,
  avatarColor,
  initials,
  workAPI,
} from '@/lib/work';

/* -------------------------------------------------------------------------
 * Work item type glyph: ADO draws each type as a small coloured symbol.
 * ---------------------------------------------------------------------- */

export function TypeIcon({ type, size = 14 }: { type: WorkItemType; size?: number }) {
  const color = TYPE_COLOR[type] ?? '#605e5c';
  const common = { width: size, height: size, viewBox: '0 0 16 16', 'aria-hidden': true, className: 'shrink-0' } as const;
  switch (type) {
    case 'Epic':
      return (
        <svg {...common}>
          <path d="M9.5 1 3 9h4.5L6 15l7-9H8.5L9.5 1Z" fill={color} />
        </svg>
      );
    case 'Feature':
      return (
        <svg {...common}>
          <path d="M3 2h10v12l-5-3-5 3V2Z" fill={color} />
        </svg>
      );
    case 'User Story':
      return (
        <svg {...common}>
          <path d="M3 1.5h10v13H3z" fill={color} />
          <path d="M5.5 5h5M5.5 8h5M5.5 11h3" stroke="#fff" strokeWidth="1.2" />
        </svg>
      );
    case 'Bug':
      return (
        <svg {...common}>
          <ellipse cx="8" cy="9.5" rx="4" ry="5" fill={color} />
          <circle cx="8" cy="3.5" r="2.2" fill={color} />
          <path d="M2 7h2.5M11.5 7H14M2 11h2.5M11.5 11H14" stroke={color} strokeWidth="1.3" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect x="2" y="2" width="12" height="12" rx="1" fill={color} />
          <path d="m4.8 8.3 2.2 2.2 4.3-4.6" stroke="#fff" strokeWidth="1.6" fill="none" />
        </svg>
      );
  }
}

/** The typed coloured bar that runs down the left of a card or form. */
export function typeStripe(type: WorkItemType): React.CSSProperties {
  return { borderLeft: `4px solid ${TYPE_COLOR[type] ?? '#605e5c'}` };
}

export function StateDot({ state }: { state: WorkItemState }) {
  return (
    <span
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
      style={{
        background: STATE_COLOR[state] ?? '#b2b2b2',
        border: state === 'Removed' ? '1px solid #a19f9d' : undefined,
      }}
      aria-hidden
    />
  );
}

export function StateLabel({ state }: { state: WorkItemState }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <StateDot state={state} />
      {state}
    </span>
  );
}

export function Avatar({ person, size = 24 }: { person: Pick<Person, 'display_name' | 'username'> | null; size?: number }) {
  if (!person) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-[color:var(--line-strong)] text-[color:var(--text-disabled)]"
        style={{ width: size, height: size, fontSize: size * 0.42 }}
        aria-hidden
      >
        ?
      </span>
    );
  }
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, fontSize: size * 0.4, background: avatarColor(person.username) }}
      title={person.display_name}
      aria-hidden
    >
      {initials(person.display_name || person.username)}
    </span>
  );
}

export function PersonLabel({ person, size = 20, emptyText = 'Unassigned' }: { person: Person | null; size?: number; emptyText?: string }) {
  if (!person && !emptyText) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar person={person} size={size} />
      <span className={`truncate ${person ? '' : 'text-[color:var(--text-secondary)]'}`}>{person ? person.display_name : emptyText}</span>
    </span>
  );
}

/* -------------------------------------------------------------------------
 * Identity picker: type to search people, pick one, or clear.
 * ---------------------------------------------------------------------- */

export function IdentityPicker({
  value,
  onChange,
  suggestions = [],
  placeholder = 'Unassigned',
  className = '',
  autoFocus = false,
  disabled = false,
}: {
  value: Person | null;
  onChange: (person: Person | null) => void;
  suggestions?: Person[];
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(autoFocus);
  const [term, setTerm] = useState('');
  const [results, setResults] = useState<Person[]>(suggestions);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handle = window.setTimeout(() => {
      if (!term.trim()) {
        setResults(suggestions);
        return;
      }
      workAPI
        .searchUsers(term.trim())
        .then(setResults)
        .catch(() => setResults([]));
    }, 180);
    return () => window.clearTimeout(handle);
  }, [term, open, suggestions]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (disabled) {
    return (
      <div className={`flex h-8 items-center px-2 text-[13px] ${className}`}>
        <PersonLabel person={value} emptyText={placeholder} />
      </div>
    );
  }

  return (
    <div ref={box} className={`relative ${className}`}>
      {open ? (
        <input
          autoFocus
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setOpen(false);
            if (event.key === 'Enter' && results[0]) {
              onChange(results[0]);
              setOpen(false);
              setTerm('');
            }
          }}
          placeholder="Search people"
          className="h-8 w-full px-2 text-[13px]"
        />
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="field-button flex h-8 w-full items-center gap-2 px-2 text-left text-[13px]"
        >
          <PersonLabel person={value} emptyText={placeholder} />
        </button>
      )}
      {open ? (
        <div className="flyout absolute left-0 right-0 top-9 z-50 max-h-64 overflow-y-auto py-1">
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onChange(null);
              setOpen(false);
              setTerm('');
            }}
          >
            <PersonLabel person={null} emptyText="Unassigned" />
          </button>
          {results.map((person) => (
            <button
              type="button"
              key={person.username}
              className="menu-item"
              onClick={() => {
                onChange(person);
                setOpen(false);
                setTerm('');
              }}
            >
              <PersonLabel person={person} />
              <span className="ml-auto pl-2 text-[12px] text-[color:var(--text-secondary)]">{person.username}</span>
            </button>
          ))}
          {results.length === 0 ? (
            <div className="px-3 py-2 text-[13px] text-[color:var(--text-secondary)]">No matching people</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------
 * Tags
 * ---------------------------------------------------------------------- */

export function Tag({ children, onRemove }: { children: ReactNode; onRemove?: () => void }) {
  return (
    <span className="tag-chip">
      {children}
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label="Remove tag" className="ml-0.5 opacity-70 hover:opacity-100">
          <XMarkIcon className="h-3 w-3" />
        </button>
      ) : null}
    </span>
  );
}

export function TagEditor({ tags, onChange, disabled }: { tags: string[]; onChange: (tags: string[]) => void; disabled?: boolean }) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');

  const commit = () => {
    const parts = draft
      .split(/[;,]/)
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length) onChange(Array.from(new Set([...tags, ...parts])));
    setDraft('');
    setAdding(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tags.map((tag) => (
        <Tag key={tag} onRemove={disabled ? undefined : () => onChange(tags.filter((item) => item !== tag))}>
          {tag}
        </Tag>
      ))}
      {disabled ? null : adding ? (
        <input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
            if (event.key === 'Escape') {
              setDraft('');
              setAdding(false);
            }
          }}
          placeholder="Tag name"
          className="h-6 w-32 px-1.5 text-[12px]"
        />
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="link text-[13px]">
          + Add tag
        </button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------
 * Dialog / panel
 * ---------------------------------------------------------------------- */

export function Dialog({
  title,
  onClose,
  children,
  footer,
  width = 520,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number | string;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto dialog-scrim bg-black/40 px-4 py-10" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="dialog-surface w-full"
        style={{ maxWidth: width }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
          <h2 className="text-[20px] font-semibold leading-7">{title}</h2>
          <button type="button" onClick={onClose} className="command-button h-8 w-8 justify-center px-0" aria-label="Close">
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
        <div className="px-6 pb-4">{children}</div>
        {footer ? <div className="flex justify-end gap-2 px-6 pb-5">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete',
  onConfirm,
  onClose,
}: {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="button-secondary h-8 px-4 text-[13px]" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="button-danger h-8 px-4 text-[13px]"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="text-[14px] text-[color:var(--text-secondary)]">{message}</div>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------
 * Feedback
 * ---------------------------------------------------------------------- */

export function MessageBar({ kind = 'error', children, onDismiss }: { kind?: 'error' | 'info' | 'success'; children: ReactNode; onDismiss?: () => void }) {
  return (
    <div className="message-bar" data-kind={kind} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="min-w-0 flex-1">{children}</span>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
          <XMarkIcon className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-6 text-[13px] text-[color:var(--text-secondary)]">
      <span className="spinner" aria-hidden />
      {label}…
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-1 text-[16px] font-semibold">{title}</div>
      {children ? <div className="max-w-md text-[13px] text-[color:var(--text-secondary)]">{children}</div> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

/** A labelled field in the ADO form style: small grey label above the control. */
export function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-[12px] font-semibold text-[color:var(--text-secondary)]">{label}</span>
      {children}
    </label>
  );
}

/** A dropdown that opens from any trigger, closing on outside click. */
export function Menu({
  trigger,
  children,
  align = 'left',
  width = 220,
}: {
  trigger: (toggle: () => void, open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative inline-block">
      {trigger(() => setOpen((value) => !value), open)}
      {open ? (
        <div className={`flyout absolute top-full z-50 mt-1 py-1 ${align === 'right' ? 'right-0' : 'left-0'}`} style={{ width }}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
