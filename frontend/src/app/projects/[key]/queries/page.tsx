'use client';

import { toast } from '@/lib/toast';
import { GridSkeleton } from '@/components/work/Skeletons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DocumentDuplicateIcon, PlayIcon, PlusIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { QueryClause, QueryDefinition, SavedQuery, WORK_ITEM_TYPES, WorkItem, errorMessage, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader } from '@/components/work/HubHeader';
import { COLUMN_LABELS, GridColumn, WorkItemGrid } from '@/components/work/WorkItemGrid';
import { WorkItemDialog, WorkItemDialogTarget } from '@/components/work/WorkItemForm';
import { ConfirmDialog, Dialog, Field, Menu, MessageBar } from '@/components/work/ui';

type FieldKind = 'string' | 'person' | 'tags' | 'path' | 'number' | 'date' | 'type' | 'state';

const FIELDS: { id: string; label: string; kind: FieldKind }[] = [
  { id: 'type', label: 'Work Item Type', kind: 'type' },
  { id: 'state', label: 'State', kind: 'state' },
  { id: 'title', label: 'Title', kind: 'string' },
  { id: 'assigned_to', label: 'Assigned To', kind: 'person' },
  { id: 'created_by', label: 'Created By', kind: 'person' },
  { id: 'iteration_path', label: 'Iteration Path', kind: 'path' },
  { id: 'area_path', label: 'Area Path', kind: 'path' },
  { id: 'tags', label: 'Tags', kind: 'tags' },
  { id: 'priority', label: 'Priority', kind: 'number' },
  { id: 'story_points', label: 'Story Points', kind: 'number' },
  { id: 'remaining_work', label: 'Remaining Work', kind: 'number' },
  { id: 'activity', label: 'Activity', kind: 'string' },
  { id: 'description', label: 'Description', kind: 'string' },
  { id: 'id', label: 'ID', kind: 'number' },
  { id: 'parent_id', label: 'Parent ID', kind: 'number' },
  { id: 'created_at', label: 'Created Date', kind: 'date' },
  { id: 'changed_at', label: 'Changed Date', kind: 'date' },
  { id: 'closed_at', label: 'Closed Date', kind: 'date' },
];

const OPERATORS: Record<FieldKind, string[]> = {
  string: ['=', '<>', 'contains', 'not contains', 'in', 'is empty', 'is not empty'],
  type: ['=', '<>', 'in'],
  state: ['=', '<>', 'in'],
  person: ['=', '<>', 'in', 'contains', 'is empty', 'is not empty'],
  tags: ['contains', 'not contains', 'is empty', 'is not empty'],
  path: ['under', 'not under', '=', '<>'],
  number: ['=', '<>', '>', '<', '>=', '<=', 'in', 'is empty', 'is not empty'],
  date: ['=', '>', '<', '>=', '<=', 'is empty', 'is not empty'],
};

const ALL_COLUMNS: GridColumn[] = [
  'id', 'type', 'title', 'assigned_to', 'state', 'area_path', 'iteration_path', 'tags', 'priority', 'story_points', 'remaining_work', 'changed_at', 'created_at', 'closed_at',
];
const DEFAULT_COLUMNS: GridColumn[] = ['id', 'type', 'title', 'assigned_to', 'state', 'tags'];

const fieldKind = (id: string): FieldKind => FIELDS.find((field) => field.id === id)?.kind ?? 'string';

const BUILT_IN: { name: string; definition: QueryDefinition }[] = [
  {
    name: 'Assigned to me',
    definition: {
      clauses: [
        { field: 'assigned_to', operator: '=', value: '@Me' },
        { and_or: 'and', field: 'state', operator: '<>', value: 'Closed' },
        { and_or: 'and', field: 'state', operator: '<>', value: 'Removed' },
      ],
      columns: DEFAULT_COLUMNS,
    },
  },
  {
    name: 'Current sprint',
    definition: { clauses: [{ field: 'iteration_path', operator: '=', value: '@CurrentIteration' }], columns: ['id', 'type', 'title', 'assigned_to', 'state', 'remaining_work'] },
  },
  {
    name: 'Active bugs',
    definition: {
      clauses: [
        { field: 'type', operator: '=', value: 'Bug' },
        { and_or: 'and', field: 'state', operator: 'in', value: 'New,Active' },
      ],
      columns: ['id', 'title', 'assigned_to', 'state', 'priority', 'created_at'],
    },
  },
  {
    name: 'Changed in the last 7 days',
    definition: { clauses: [{ field: 'changed_at', operator: '>=', value: '@Today - 7' }], columns: ['id', 'type', 'title', 'assigned_to', 'state', 'changed_at'] },
  },
  {
    name: 'Unassigned open work',
    definition: {
      clauses: [
        { field: 'assigned_to', operator: 'is empty', value: '' },
        { and_or: 'and', field: 'state', operator: 'in', value: 'New,Active,Resolved' },
      ],
      columns: DEFAULT_COLUMNS,
    },
  },
];

function ValueInput({ clause, onChange, people }: { clause: QueryClause; onChange: (value: string) => void; people: { username: string; display_name: string }[] }) {
  const kind = fieldKind(clause.field);
  if (clause.operator === 'is empty' || clause.operator === 'is not empty') return <span className="text-[12px] text-[color:var(--text-disabled)]">—</span>;
  const listId = `values-${kind}`;
  const options: string[] =
    kind === 'type'
      ? WORK_ITEM_TYPES
      : kind === 'state'
        ? ['New', 'Active', 'Resolved', 'Closed', 'Removed']
        : kind === 'person'
          ? ['@Me', ...people.map((person) => person.username)]
          : kind === 'path'
            ? ['@CurrentIteration']
            : kind === 'date'
              ? ['@Today', '@Today - 7', '@Today - 30']
              : [];
  return (
    <>
      <input
        value={clause.value}
        onChange={(event) => onChange(event.target.value)}
        list={options.length ? listId : undefined}
        type={kind === 'date' && !clause.value.startsWith('@') && clause.value ? 'date' : 'text'}
        placeholder={kind === 'date' ? 'YYYY-MM-DD or @Today - 7' : clause.operator === 'in' ? 'Comma separated' : 'Value'}
        className="h-8 w-full px-2 text-[13px]"
        aria-label="Value"
      />
      {options.length ? (
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

export default function QueriesPage() {
  const { projectKey, people } = useProject();
  const [saved, setSaved] = useState<SavedQuery[]>([]);
  const [active, setActive] = useState<{ saved: SavedQuery | null; name: string }>({ saved: null, name: 'Untitled query' });
  const [definition, setDefinition] = useState<QueryDefinition>(BUILT_IN[0].definition);
  const [results, setResults] = useState<WorkItem[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<WorkItemDialogTarget>(null);
  const [saveAs, setSaveAs] = useState<{ name: string; folder: 'my' | 'shared' } | null>(null);
  const [toDelete, setToDelete] = useState<SavedQuery | null>(null);
  const [lastRun, setLastRun] = useState<string>('');

  const loadSaved = useCallback(() => {
    workAPI.queries(projectKey).then(setSaved).catch((caught) => setError(errorMessage(caught, 'Could not load saved queries')));
  }, [projectKey]);
  useEffect(loadSaved, [loadSaved]);

  const run = useCallback(
    async (next: QueryDefinition = definition) => {
      setRunning(true);
      setError(null);
      try {
        setResults(await workAPI.runQuery(projectKey, next));
        setLastRun(JSON.stringify(next.clauses));
      } catch (caught) {
        setError(errorMessage(caught, 'The query failed'));
      } finally {
        setRunning(false);
      }
    },
    [definition, projectKey],
  );

  useEffect(() => {
    void run(BUILT_IN[0].definition);
    setActive({ saved: null, name: BUILT_IN[0].name });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectKey]);

  const open = (name: string, query: QueryDefinition, savedQuery: SavedQuery | null) => {
    const normalized = { ...query, columns: query.columns?.length ? query.columns : DEFAULT_COLUMNS };
    setActive({ saved: savedQuery, name });
    setDefinition(normalized);
    void run(normalized);
  };

  const setClause = (index: number, patch: Partial<QueryClause>) =>
    setDefinition((current) => ({
      ...current,
      clauses: current.clauses.map((clause, i) => {
        if (i !== index) return clause;
        const next = { ...clause, ...patch };
        if (patch.field && !OPERATORS[fieldKind(patch.field)].includes(next.operator)) next.operator = OPERATORS[fieldKind(patch.field)][0];
        return next;
      }),
    }));

  const columns = (definition.columns?.length ? definition.columns : DEFAULT_COLUMNS) as GridColumn[];
  const dirty = useMemo(() => JSON.stringify(definition.clauses) !== lastRun, [definition.clauses, lastRun]);

  const saveExisting = async () => {
    if (!active.saved) return;
    try {
      const updated = await workAPI.updateQuery(active.saved.id, { definition });
      setActive({ saved: updated, name: updated.name });
      toast(`Query "${updated.name}" saved`);
      loadSaved();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not save the query'));
    }
  };

  const savedSections: { title: string; rows: SavedQuery[] }[] = [
    { title: 'My Queries', rows: saved.filter((query) => query.folder === 'my') },
    { title: 'Shared Queries', rows: saved.filter((query) => query.folder === 'shared') },
  ];

  return (
    <>
      <HubHeader
        title="Queries"
        titleAddon={<span className="text-[14px] font-semibold text-[color:var(--text-secondary)]">/ {active.name}</span>}
        commands={
          <>
            <button type="button" className="command-button" onClick={() => void run()} disabled={running}>
              <PlayIcon className="h-4 w-4" /> Run query
            </button>
            {active.saved ? (
              <button type="button" className="command-button" onClick={() => void saveExisting()}>
                Save query
              </button>
            ) : null}
            <button type="button" className="command-button" onClick={() => setSaveAs({ name: active.saved ? `${active.name} (copy)` : active.name === 'Untitled query' ? '' : active.name, folder: 'my' })}>
              <DocumentDuplicateIcon className="h-4 w-4" /> Save as…
            </button>
            <button
              type="button"
              className="command-button"
              onClick={() => {
                setActive({ saved: null, name: 'Untitled query' });
                setDefinition({ clauses: [{ field: 'type', operator: '=', value: 'User Story' }], columns: DEFAULT_COLUMNS });
                setResults(null);
                setLastRun('');
              }}
            >
              <PlusIcon className="h-4 w-4" /> New query
            </button>
            <Menu
              width={220}
              trigger={(toggle) => (
                <button type="button" className="command-button" onClick={toggle}>
                  Column options
                </button>
              )}
            >
              {() =>
                ALL_COLUMNS.map((column) => (
                  <label key={column} className="menu-item cursor-pointer">
                    <input
                      type="checkbox"
                      checked={columns.includes(column)}
                      disabled={column === 'title'}
                      onChange={() =>
                        setDefinition((current) => {
                          const currentColumns = (current.columns?.length ? current.columns : DEFAULT_COLUMNS) as GridColumn[];
                          const next = currentColumns.includes(column) ? currentColumns.filter((value) => value !== column) : ALL_COLUMNS.filter((value) => value === column || currentColumns.includes(value));
                          return { ...current, columns: next };
                        })
                      }
                    />
                    {COLUMN_LABELS[column]}
                  </label>
                ))
              }
            </Menu>
          </>
        }
      />
      <div className="flex flex-col lg:flex-row">
        <aside className="w-full shrink-0 border-r border-[color:var(--line)] bg-[color:var(--surface-alt)] py-3 lg:w-[250px]">
          <div className="px-4 pb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">Starter queries</div>
          {BUILT_IN.map((query) => (
            <button key={query.name} type="button" className="menu-item" data-active={!active.saved && active.name === query.name} onClick={() => open(query.name, query.definition, null)}>
              {query.name}
            </button>
          ))}
          {savedSections.map((section) => (
            <div key={section.title} className="mt-3">
              <div className="px-4 pb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">{section.title}</div>
              {section.rows.length === 0 ? <div className="px-4 text-[12px] text-[color:var(--text-disabled)]">None yet</div> : null}
              {section.rows.map((query) => (
                <div key={query.id} className="group flex items-center">
                  <button type="button" className="menu-item min-w-0 flex-1" data-active={active.saved?.id === query.id} onClick={() => open(query.name, query.definition, query)}>
                    <span className="truncate">{query.name}</span>
                  </button>
                  <button type="button" className="command-button mr-1 h-6 w-6 justify-center px-0 opacity-0 group-hover:opacity-100" aria-label={`Delete ${query.name}`} onClick={() => setToDelete(query)}>
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ))}
        </aside>

        <div className="min-w-0 flex-1">
          <div className="border-b border-[color:var(--line)] px-4 py-3 sm:px-6">
            <table className="w-full max-w-4xl text-[13px]">
              <thead>
                <tr className="text-left text-[12px] text-[color:var(--text-secondary)]">
                  <th className="w-20 pb-1 font-semibold">And/Or</th>
                  <th className="w-48 pb-1 font-semibold">Field</th>
                  <th className="w-36 pb-1 font-semibold">Operator</th>
                  <th className="pb-1 font-semibold">Value</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {definition.clauses.map((clause, index) => (
                  <tr key={index}>
                    <td className="py-0.5 pr-2">
                      {index === 0 ? null : (
                        <select value={clause.and_or ?? 'and'} onChange={(event) => setClause(index, { and_or: event.target.value as 'and' | 'or' })} className="h-8 w-full px-1 text-[13px]" aria-label="And or">
                          <option value="and">And</option>
                          <option value="or">Or</option>
                        </select>
                      )}
                    </td>
                    <td className="py-0.5 pr-2">
                      <select value={clause.field} onChange={(event) => setClause(index, { field: event.target.value })} className="h-8 w-full px-1 text-[13px]" aria-label="Field">
                        {FIELDS.map((field) => (
                          <option key={field.id} value={field.id}>
                            {field.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-0.5 pr-2">
                      <select value={clause.operator} onChange={(event) => setClause(index, { operator: event.target.value })} className="h-8 w-full px-1 text-[13px]" aria-label="Operator">
                        {OPERATORS[fieldKind(clause.field)].map((operator) => (
                          <option key={operator} value={operator}>
                            {operator}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-0.5 pr-2">
                      <ValueInput clause={clause} onChange={(value) => setClause(index, { value })} people={people} />
                    </td>
                    <td className="py-0.5">
                      <button
                        type="button"
                        className="command-button h-7 w-7 justify-center px-0"
                        aria-label="Remove clause"
                        onClick={() => setDefinition((current) => ({ ...current, clauses: current.clauses.filter((_, i) => i !== index) }))}
                      >
                        <XMarkIcon className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                className="link text-[13px]"
                onClick={() => setDefinition((current) => ({ ...current, clauses: [...current.clauses, { and_or: 'and', field: 'title', operator: 'contains', value: '' }] }))}
              >
                + Add new clause
              </button>
              <span className="text-[12px] text-[color:var(--text-disabled)]">Macros: @Me, @Today - 7, @CurrentIteration. And binds tighter than Or.</span>
              {dirty ? (
                <button type="button" className="button-primary ml-auto h-7 px-3 text-[12px]" onClick={() => void run()}>
                  Run
                </button>
              ) : null}
            </div>
          </div>

          {error ? (
            <div className="px-4 pt-3 sm:px-6">
              <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
            </div>
          ) : null}
          <div className="px-2 pb-6 sm:px-4">
            {running && !results ? (
              <GridSkeleton label="Running query" columns={4} />
            ) : results ? (
              <>
                <div className="px-2 pb-1 pt-3 text-[13px] text-[color:var(--text-secondary)]">{results.length} result{results.length === 1 ? '' : 's'}</div>
                <WorkItemGrid items={results} columns={columns} onOpen={(item) => setDialog({ id: item.id })} emptyText="No work items match this query." />
              </>
            ) : (
              <p className="px-4 py-6 text-[13px] text-[color:var(--text-secondary)]">Build your clauses, then run the query.</p>
            )}
          </div>
        </div>
      </div>

      <WorkItemDialog target={dialog} onClose={() => setDialog(null)} onChanged={() => void run()} />

      {saveAs ? (
        <Dialog
          title="Save query"
          onClose={() => setSaveAs(null)}
          width={440}
          footer={
            <>
              <button type="button" className="button-secondary h-8 px-4 text-[13px]" onClick={() => setSaveAs(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="button-primary h-8 px-4 text-[13px]"
                disabled={!saveAs.name.trim()}
                onClick={async () => {
                  try {
                    const created = await workAPI.createQuery(projectKey, { name: saveAs.name.trim(), folder: saveAs.folder, definition });
                    setActive({ saved: created, name: created.name });
                    setSaveAs(null);
                    toast(`Query "${created.name}" saved to ${created.folder === 'shared' ? 'Shared queries' : 'My queries'}`);
                    loadSaved();
                  } catch (caught) {
                    setError(errorMessage(caught, 'Could not save the query'));
                    setSaveAs(null);
                  }
                }}
              >
                Save
              </button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Name">
              <input autoFocus value={saveAs.name} onChange={(event) => setSaveAs({ ...saveAs, name: event.target.value })} className="h-8 w-full px-2 text-[13px]" />
            </Field>
            <Field label="Folder">
              <select value={saveAs.folder} onChange={(event) => setSaveAs({ ...saveAs, folder: event.target.value as 'my' | 'shared' })} className="h-8 w-full px-2 text-[13px]">
                <option value="my">My Queries (only you)</option>
                <option value="shared">Shared Queries (whole project)</option>
              </select>
            </Field>
          </div>
        </Dialog>
      ) : null}
      {toDelete ? (
        <ConfirmDialog
          title={`Delete "${toDelete.name}"?`}
          message="The saved query is removed. Work items are not affected."
          onClose={() => setToDelete(null)}
          onConfirm={async () => {
            try {
              await workAPI.deleteQuery(toDelete.id);
              toast(`Query "${toDelete.name}" deleted`);
              if (active.saved?.id === toDelete.id) setActive({ saved: null, name: 'Untitled query' });
              loadSaved();
            } catch (caught) {
              setError(errorMessage(caught, 'Could not delete the query'));
            }
            setToDelete(null);
          }}
        />
      ) : null}
    </>
  );
}
