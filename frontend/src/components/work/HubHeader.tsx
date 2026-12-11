'use client';

import { ReactNode } from 'react';
import { ChevronDownIcon, PlusIcon } from '@heroicons/react/24/outline';
import { WORK_ITEM_TYPES, WorkItemType } from '@/lib/work';
import { Menu, TypeIcon } from '@/components/work/ui';

/** Page title row plus an optional pivot strip and command bar, ADO hub style. */
export function HubHeader({
  title,
  titleAddon,
  actions,
  pivots,
  commands,
}: {
  title: ReactNode;
  titleAddon?: ReactNode;
  actions?: ReactNode;
  pivots?: ReactNode;
  commands?: ReactNode;
}) {
  return (
    <div className="border-b border-[color:var(--line)] bg-[color:var(--surface)]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-1 pt-4 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="app-title truncate">{title}</h1>
          {titleAddon}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
      {pivots ? <div className="flex items-center gap-1 overflow-x-auto px-3 sm:px-5">{pivots}</div> : null}
      {commands ? (
        <div className="flex flex-wrap items-center gap-1 border-t border-[color:var(--line)] px-3 py-1 sm:px-5">{commands}</div>
      ) : null}
    </div>
  );
}

export function Pivot({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="pivot whitespace-nowrap" data-selected={selected} onClick={onClick}>
      {children}
    </button>
  );
}

export function NewWorkItemMenu({
  onPick,
  types = WORK_ITEM_TYPES,
  label = 'New Work Item',
  primary = false,
}: {
  onPick: (type: WorkItemType) => void;
  types?: WorkItemType[];
  label?: string;
  primary?: boolean;
}) {
  return (
    <Menu
      width={200}
      trigger={(toggle) => (
        <button type="button" onClick={toggle} className={primary ? 'button-primary inline-flex h-8 items-center gap-1.5 px-3 text-[13px]' : 'command-button'}>
          <PlusIcon className="h-4 w-4" />
          {label}
          <ChevronDownIcon className="h-3.5 w-3.5" />
        </button>
      )}
    >
      {(close) =>
        types.map((type) => (
          <button
            key={type}
            type="button"
            className="menu-item"
            onClick={() => {
              close();
              onPick(type);
            }}
          >
            <TypeIcon type={type} /> {type}
          </button>
        ))
      }
    </Menu>
  );
}
