'use client';

import { FunnelIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Person, WorkItem, WorkItemState, WorkItemType } from '@/lib/work';
import { Menu, PersonLabel, StateDot, TypeIcon } from '@/components/work/ui';

export interface ItemFilters {
  keyword: string;
  types: WorkItemType[];
  states: WorkItemState[];
  assignees: string[]; // usernames; '' means unassigned
  tags: string[];
}

export const EMPTY_FILTERS: ItemFilters = { keyword: '', types: [], states: [], assignees: [], tags: [] };

export function hasFilters(filters: ItemFilters): boolean {
  return Boolean(filters.keyword || filters.types.length || filters.states.length || filters.assignees.length || filters.tags.length);
}

export function matchesFilters(item: WorkItem, filters: ItemFilters): boolean {
  if (filters.keyword) {
    const term = filters.keyword.toLowerCase();
    const haystack = `${item.id} ${item.key} ${item.title} ${item.tags.join(' ')}`.toLowerCase();
    if (!haystack.includes(term)) return false;
  }
  if (filters.types.length && !filters.types.includes(item.type)) return false;
  if (filters.states.length && !filters.states.includes(item.state)) return false;
  if (filters.assignees.length && !filters.assignees.includes(item.assigned_to?.username ?? '')) return false;
  if (filters.tags.length && !filters.tags.some((tag) => item.tags.includes(tag))) return false;
  return true;
}

function MultiPick<T extends string>({
  label,
  options,
  selected,
  onChange,
  render,
}: {
  label: string;
  options: T[];
  selected: T[];
  onChange: (values: T[]) => void;
  render?: (value: T) => React.ReactNode;
}) {
  return (
    <Menu
      width={240}
      trigger={(toggle, open) => (
        <button
          type="button"
          onClick={toggle}
          className="field-button inline-flex h-8 items-center gap-1 px-2 text-[13px]"
          style={selected.length || open ? { borderColor: 'var(--line-strong)', background: 'var(--surface)' } : undefined}
        >
          {label}
          {selected.length ? <span className="ado-pill h-[18px] px-1.5">{selected.length}</span> : null}
        </button>
      )}
    >
      {() => (
        <div className="max-h-72 overflow-y-auto">
          {options.length === 0 ? <div className="px-3 py-2 text-[13px] text-[color:var(--text-secondary)]">Nothing to filter</div> : null}
          {options.map((option) => {
            const checked = selected.includes(option);
            return (
              <label key={option || '(none)'} className="menu-item cursor-pointer">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onChange(checked ? selected.filter((value) => value !== option) : [...selected, option])}
                />
                {render ? render(option) : option}
              </label>
            );
          })}
        </div>
      )}
    </Menu>
  );
}

/** The ADO filter bar: keyword plus type, assignee, state and tag pickers. */
export function FilterBar({
  filters,
  onChange,
  items,
  people,
  showTypes = true,
  showStates = true,
}: {
  filters: ItemFilters;
  onChange: (filters: ItemFilters) => void;
  items: WorkItem[];
  people: Person[];
  showTypes?: boolean;
  showStates?: boolean;
}) {
  const types = Array.from(new Set(items.map((item) => item.type))) as WorkItemType[];
  const states = Array.from(new Set(items.map((item) => item.state))) as WorkItemState[];
  const tags = Array.from(new Set(items.flatMap((item) => item.tags))).sort();
  const peopleByName = new Map<string, Person>();
  for (const person of people) peopleByName.set(person.username, person);
  for (const item of items) if (item.assigned_to) peopleByName.set(item.assigned_to.username, item.assigned_to);
  const assignees = ['', ...Array.from(peopleByName.keys()).sort()];

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--line)] bg-[color:var(--surface)] px-4 py-2 sm:px-6">
      <FunnelIcon className="h-4 w-4 text-[color:var(--text-secondary)]" aria-hidden />
      <input
        value={filters.keyword}
        onChange={(event) => onChange({ ...filters, keyword: event.target.value })}
        placeholder="Filter by keyword"
        className="h-8 w-56 px-2 text-[13px]"
        aria-label="Filter by keyword"
      />
      {showTypes ? (
        <MultiPick
          label="Types"
          options={types}
          selected={filters.types}
          onChange={(values) => onChange({ ...filters, types: values })}
          render={(value) => (
            <span className="inline-flex items-center gap-2">
              <TypeIcon type={value} /> {value}
            </span>
          )}
        />
      ) : null}
      <MultiPick
        label="Assigned to"
        options={assignees}
        selected={filters.assignees}
        onChange={(values) => onChange({ ...filters, assignees: values })}
        render={(value) => <PersonLabel person={peopleByName.get(value) ?? null} size={18} />}
      />
      {showStates ? (
        <MultiPick
          label="States"
          options={states}
          selected={filters.states}
          onChange={(values) => onChange({ ...filters, states: values })}
          render={(value) => (
            <span className="inline-flex items-center gap-2">
              <StateDot state={value} /> {value}
            </span>
          )}
        />
      ) : null}
      <MultiPick label="Tags" options={tags} selected={filters.tags} onChange={(values) => onChange({ ...filters, tags: values })} />
      {hasFilters(filters) ? (
        <button type="button" className="command-button" onClick={() => onChange(EMPTY_FILTERS)}>
          <XMarkIcon className="h-4 w-4" /> Clear
        </button>
      ) : null}
    </div>
  );
}
