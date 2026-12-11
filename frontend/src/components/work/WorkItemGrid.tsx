'use client';

import { useMemo, useState } from 'react';
import { ChevronDownIcon, ChevronUpIcon } from '@heroicons/react/24/outline';
import { WorkItem, formatDate, relativeTime } from '@/lib/work';
import { PersonLabel, StateLabel, Tag, TypeIcon } from '@/components/work/ui';

export type GridColumn =
  | 'id'
  | 'type'
  | 'title'
  | 'assigned_to'
  | 'state'
  | 'area_path'
  | 'iteration_path'
  | 'tags'
  | 'priority'
  | 'story_points'
  | 'remaining_work'
  | 'changed_at'
  | 'created_at'
  | 'closed_at'
  | 'comment_count';

export const COLUMN_LABELS: Record<GridColumn, string> = {
  id: 'ID',
  type: 'Work Item Type',
  title: 'Title',
  assigned_to: 'Assigned To',
  state: 'State',
  area_path: 'Area Path',
  iteration_path: 'Iteration Path',
  tags: 'Tags',
  priority: 'Priority',
  story_points: 'Story Points',
  remaining_work: 'Remaining Work',
  changed_at: 'Changed Date',
  created_at: 'Created Date',
  closed_at: 'Closed Date',
  comment_count: 'Comments',
};

function sortValue(item: WorkItem, column: GridColumn): string | number {
  switch (column) {
    case 'assigned_to':
      return item.assigned_to?.display_name.toLowerCase() ?? '~';
    case 'tags':
      return item.tags.join(',').toLowerCase();
    case 'id':
    case 'priority':
    case 'story_points':
    case 'remaining_work':
    case 'comment_count':
      return (item[column] as number | null) ?? -1;
    default:
      return String(item[column] ?? '').toLowerCase();
  }
}

function Cell({ item, column }: { item: WorkItem; column: GridColumn }) {
  switch (column) {
    case 'id':
      return <span className="text-[color:var(--text-secondary)]">{item.id}</span>;
    case 'type':
      return (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <TypeIcon type={item.type} /> {item.type}
        </span>
      );
    case 'title':
      return (
        <span className="flex min-w-0 items-center gap-2">
          <TypeIcon type={item.type} />
          <span className="truncate font-normal text-[color:var(--text-primary)] hover:underline">{item.title}</span>
        </span>
      );
    case 'assigned_to':
      return <PersonLabel person={item.assigned_to} size={18} />;
    case 'state':
      return <StateLabel state={item.state} />;
    case 'tags':
      return (
        <span className="flex flex-wrap gap-1">
          {item.tags.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </span>
      );
    case 'changed_at':
      return <span className="whitespace-nowrap text-[color:var(--text-secondary)]">{relativeTime(item.changed_at)}</span>;
    case 'created_at':
    case 'closed_at':
      return <span className="whitespace-nowrap text-[color:var(--text-secondary)]">{formatDate(item[column])}</span>;
    case 'area_path':
    case 'iteration_path':
      return <span className="block max-w-[220px] truncate text-[color:var(--text-secondary)]" title={item[column]}>{item[column]}</span>;
    default: {
      const value = item[column];
      return <span>{value === null || value === undefined ? '' : String(value)}</span>;
    }
  }
}

/** A sortable, selectable work item table in the ADO query results style. */
export function WorkItemGrid({
  items,
  columns,
  onOpen,
  selectable = false,
  selected,
  onSelectionChange,
  initialSort,
  emptyText = 'No work items',
}: {
  items: WorkItem[];
  columns: GridColumn[];
  onOpen: (item: WorkItem) => void;
  selectable?: boolean;
  selected?: Set<number>;
  onSelectionChange?: (ids: Set<number>) => void;
  initialSort?: { column: GridColumn; direction: 'asc' | 'desc' };
  emptyText?: string;
}) {
  const [sort, setSort] = useState<{ column: GridColumn; direction: 'asc' | 'desc' } | null>(initialSort ?? null);

  const rows = useMemo(() => {
    if (!sort) return items;
    const factor = sort.direction === 'asc' ? 1 : -1;
    return [...items].sort((a, b) => {
      const left = sortValue(a, sort.column);
      const right = sortValue(b, sort.column);
      return (left < right ? -1 : left > right ? 1 : 0) * factor;
    });
  }, [items, sort]);

  const allSelected = selectable && rows.length > 0 && rows.every((row) => selected?.has(row.id));

  const toggle = (id: number) => {
    if (!selected || !onSelectionChange) return;
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectionChange(next);
  };

  return (
    <div className="overflow-x-auto">
      <table className="ado-table">
        <thead>
          <tr>
            {selectable ? (
              <th className="w-8">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={allSelected}
                  onChange={() => onSelectionChange?.(allSelected ? new Set() : new Set(rows.map((row) => row.id)))}
                />
              </th>
            ) : null}
            {columns.map((column) => (
              <th key={column} className={column === 'title' ? 'w-full min-w-[260px]' : ''}>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 hover:text-[color:var(--text-primary)]"
                  onClick={() =>
                    setSort((current) =>
                      current?.column === column ? { column, direction: current.direction === 'asc' ? 'desc' : 'asc' } : { column, direction: 'asc' },
                    )
                  }
                >
                  {COLUMN_LABELS[column]}
                  {sort?.column === column ? (
                    sort.direction === 'asc' ? <ChevronUpIcon className="h-3 w-3" /> : <ChevronDownIcon className="h-3 w-3" />
                  ) : null}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length + (selectable ? 1 : 0)} className="py-10 text-center text-[color:var(--text-secondary)]">
                {emptyText}
              </td>
            </tr>
          ) : (
            rows.map((item) => (
              <tr
                key={item.id}
                className="cursor-pointer"
                style={selected?.has(item.id) ? { background: 'var(--accent-wash-soft)' } : undefined}
                onClick={() => onOpen(item)}
              >
                {selectable ? (
                  <td onClick={(event) => event.stopPropagation()}>
                    <input type="checkbox" aria-label={`Select ${item.id}`} checked={selected?.has(item.id) ?? false} onChange={() => toggle(item.id)} />
                  </td>
                ) : null}
                {columns.map((column) => (
                  <td key={column} className={column === 'title' ? 'max-w-0' : ''}>
                    <Cell item={item} column={column} />
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
