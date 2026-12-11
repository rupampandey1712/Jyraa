'use client';

import { toastDeleted } from '@/lib/work-toasts';
import { toast } from '@/lib/toast';
import { FormSkeleton } from '@/components/work/Skeletons';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ChatBubbleLeftIcon,
  EllipsisHorizontalIcon,
  LinkIcon,
  PaperClipIcon,
  PlusIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { attachmentAPI } from '@/lib/api';
import {
  ACTIVITIES,
  ALLOWED_PARENTS,
  CHILD_TYPE,
  Comment,
  HistoryRevision,
  PRIORITIES,
  Person,
  RISKS,
  SEVERITIES,
  STATES_BY_TYPE,
  VALUE_AREAS,
  WORK_ITEM_TYPES,
  WorkItem,
  WorkItemLinks,
  WorkItemPatch,
  WorkItemState,
  WorkItemType,
  errorMessage,
  formatDate,
  relativeTime,
  workAPI,
} from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { Markdown, MarkdownField } from '@/components/work/Markdown';
import { useAuth } from '@/lib/auth-context';
import {
  Avatar,
  ConfirmDialog,
  Field,
  IdentityPicker,
  Menu,
  MessageBar,
  PersonLabel,
  Spinner,
  StateDot,
  StateLabel,
  TagEditor,
  TypeIcon,
  typeStripe,
} from '@/components/work/ui';

type Draft = {
  type: WorkItemType;
  title: string;
  description: string;
  state: WorkItemState;
  assigned_to: Person | null;
  priority: number | null;
  story_points: string;
  original_estimate: string;
  remaining_work: string;
  completed_work: string;
  activity: string;
  value_area: string;
  risk: string;
  severity: string;
  acceptance_criteria: string;
  repro_steps: string;
  tags: string[];
  area_id: number | null;
  iteration_id: number | null;
  parent_id: number | null;
  start_date: string;
  target_date: string;
  due_date: string;
};

export interface NewItemDefaults {
  type: WorkItemType;
  parent_id?: number | null;
  iteration_id?: number | null;
  area_id?: number | null;
  title?: string;
}

const num = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));

function draftFrom(item: WorkItem): Draft {
  return {
    type: item.type,
    title: item.title,
    description: item.description ?? '',
    state: item.state,
    assigned_to: item.assigned_to,
    priority: item.priority,
    story_points: num(item.story_points),
    original_estimate: num(item.original_estimate),
    remaining_work: num(item.remaining_work),
    completed_work: item.completed_work ? String(item.completed_work) : '',
    activity: item.activity ?? '',
    value_area: item.value_area ?? '',
    risk: item.risk ?? '',
    severity: item.severity ?? '',
    acceptance_criteria: item.acceptance_criteria ?? '',
    repro_steps: item.repro_steps ?? '',
    tags: item.tags,
    area_id: item.area_id,
    iteration_id: item.iteration_id,
    parent_id: item.parent_id,
    start_date: item.start_date ?? '',
    target_date: item.target_date ?? '',
    due_date: item.due_date ?? '',
  };
}

function blankDraft(defaults: NewItemDefaults, rootArea: number | null, rootIteration: number | null): Draft {
  return {
    type: defaults.type,
    title: defaults.title ?? '',
    description: '',
    state: 'New',
    assigned_to: null,
    priority: defaults.type === 'Task' ? null : 2,
    story_points: '',
    original_estimate: '',
    remaining_work: '',
    completed_work: '',
    activity: '',
    value_area: defaults.type === 'Task' || defaults.type === 'Bug' ? '' : 'Business',
    risk: '',
    severity: defaults.type === 'Bug' ? '3 - Medium' : '',
    acceptance_criteria: '',
    repro_steps: '',
    tags: [],
    area_id: defaults.area_id ?? rootArea,
    iteration_id: defaults.iteration_id ?? rootIteration,
    parent_id: defaults.parent_id ?? null,
    start_date: '',
    target_date: '',
    due_date: '',
  };
}

/** Turn a draft into the PATCH body, sending only what differs from `base`. */
function toPatch(draft: Draft, base: Draft | null): WorkItemPatch {
  const parseNumber = (value: string) => (value.trim() === '' ? null : Number(value));
  const full: WorkItemPatch = {
    type: draft.type,
    title: draft.title.trim(),
    description: draft.description || null,
    state: draft.state,
    assigned_to: draft.assigned_to?.username ?? null,
    priority: draft.priority,
    story_points: parseNumber(draft.story_points),
    original_estimate: parseNumber(draft.original_estimate),
    remaining_work: parseNumber(draft.remaining_work),
    completed_work: parseNumber(draft.completed_work),
    activity: draft.activity || null,
    value_area: draft.value_area || null,
    risk: draft.risk || null,
    severity: draft.severity || null,
    acceptance_criteria: draft.acceptance_criteria || null,
    repro_steps: draft.repro_steps || null,
    tags: draft.tags,
    area_id: draft.area_id ?? undefined,
    iteration_id: draft.iteration_id ?? undefined,
    parent_id: draft.parent_id,
    start_date: draft.start_date || null,
    target_date: draft.target_date || null,
    due_date: draft.due_date || null,
  };
  if (!base) return full;
  const before = toPatch(base, null) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(full)) {
    if (JSON.stringify(value) !== JSON.stringify(before[key])) patch[key] = value;
  }
  return patch as WorkItemPatch;
}

const isPlanningType = (type: WorkItemType) => type === 'Epic' || type === 'Feature';

function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-2 flex items-center justify-between border-b border-[color:var(--line)] pb-1">
        <h3 className="section-title">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

function SelectField({
  label,
  value,
  onChange,
  options,
  allowEmpty = true,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: (string | { value: string; label: string })[];
  allowEmpty?: boolean;
  disabled?: boolean;
}) {
  return (
    <Field label={label}>
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} className="ghost-field h-8 w-full px-2 text-[13px]">
        {allowEmpty ? <option value="" /> : null}
        {options.map((option) =>
          typeof option === 'string' ? (
            <option key={option} value={option}>
              {option}
            </option>
          ) : (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ),
        )}
      </select>
    </Field>
  );
}

function NumberField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <Field label={label}>
      <input
        type="number"
        min={0}
        step="any"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="ghost-field h-8 w-full px-2 text-[13px]"
      />
    </Field>
  );
}

function DateField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return (
    <Field label={label}>
      {disabled ? (
        <div className="flex h-8 items-center px-2 text-[13px]">{value ? formatDate(value) : ''}</div>
      ) : (
        <input type="date" value={value} onChange={(event) => onChange(event.target.value)} className="ghost-field h-8 w-full px-2 text-[13px]" />
      )}
    </Field>
  );
}

/* -------------------------------------------------------------------------
 * Discussion
 * ---------------------------------------------------------------------- */

function Discussion({ itemId, projectKey, canEdit }: { itemId: number; projectKey: string; canEdit: boolean }) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    workAPI.comments(itemId).then(setComments).catch((caught) => setError(errorMessage(caught, 'Could not load the discussion')));
  }, [itemId]);

  const post = async () => {
    if (!draft.trim()) return;
    setBusy(true);
    try {
      const comment = await workAPI.addComment(itemId, draft.trim());
      setComments((previous) => [...(previous ?? []), comment]);
      setDraft('');
    } catch (caught) {
      setError(errorMessage(caught, 'Could not post the comment'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Discussion">
      {error ? <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar> : null}
      <div className={canEdit ? 'mb-4' : 'hidden'}>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void post();
          }}
          rows={draft ? 4 : 2}
          placeholder="Add a comment. Markdown and #id mentions are supported."
          className="w-full px-3 py-2 text-[13px]"
        />
        {draft ? (
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="button-secondary h-8 px-3 text-[13px]" onClick={() => setDraft('')}>
              Cancel
            </button>
            <button type="button" className="button-primary h-8 px-3 text-[13px]" onClick={() => void post()} disabled={busy}>
              Comment
            </button>
          </div>
        ) : null}
      </div>
      {comments === null ? (
        <Spinner label="Loading discussion" />
      ) : comments.length === 0 ? (
        <p className="text-[13px] text-[color:var(--text-secondary)]">No comments yet.</p>
      ) : (
        <ol className="space-y-4">
          {[...comments].reverse().map((comment) => (
            <li key={comment.comment_id} className="flex gap-3">
              <Avatar person={{ display_name: comment.display_name, username: comment.username }} size={28} />
              <div className="min-w-0 flex-1">
                <div className="mb-1 text-[12px] text-[color:var(--text-secondary)]">
                  <span className="font-semibold text-[color:var(--text-primary)]">{comment.display_name}</span> commented{' '}
                  {relativeTime(comment.created_at)}
                </div>
                <div className="card px-3 py-2">
                  <Markdown source={comment.body} projectKey={projectKey} />
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}

/* -------------------------------------------------------------------------
 * History, links, attachments
 * ---------------------------------------------------------------------- */

function HistoryTab({ itemId }: { itemId: number }) {
  const [revisions, setRevisions] = useState<HistoryRevision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    workAPI.history(itemId).then(setRevisions).catch((caught) => setError(errorMessage(caught, 'Could not load history')));
  }, [itemId]);
  if (error) return <MessageBar>{error}</MessageBar>;
  if (!revisions) return <Spinner label="Loading history" />;
  const clip = (value: string | null) => (value && value.length > 160 ? `${value.slice(0, 160)}…` : value);
  return (
    <ol className="max-w-3xl space-y-4">
      {revisions.map((revision, index) => (
        <li key={index} className="flex gap-3">
          <Avatar person={revision.user} size={28} />
          <div className="min-w-0 flex-1">
            <div className="text-[13px]">
              <span className="font-semibold">{revision.user?.display_name ?? 'Someone'}</span>{' '}
              <span className="text-[color:var(--text-secondary)]">
                {revision.changes[0]?.field === 'created' ? 'created the work item' : `changed ${revision.changes.length} field${revision.changes.length === 1 ? '' : 's'}`} ·{' '}
                {relativeTime(revision.changed_at)}
              </span>
            </div>
            {revision.changes[0]?.field !== 'created' ? (
              <table className="mt-1 text-[13px]">
                <tbody>
                  {revision.changes.map((change, changeIndex) => (
                    <tr key={changeIndex}>
                      <td className="whitespace-nowrap py-0.5 pr-4 align-top text-[color:var(--text-secondary)]">{change.label}</td>
                      <td className="py-0.5 align-top">
                        {change.old_value ? <span className="mr-2 text-[color:var(--text-disabled)] line-through">{clip(change.old_value)}</span> : null}
                        <span>{clip(change.new_value) ?? <em className="text-[color:var(--text-disabled)]">cleared</em>}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

function LinkRow({ item, label, onRemove }: { item: WorkItem; label?: string; onRemove?: () => void }) {
  const { projectKey } = useProject();
  return (
    <div className="grid-row flex items-center gap-2 px-2 py-1.5 text-[13px]">
      <TypeIcon type={item.type} />
      <Link href={`/projects/${item.project_key || projectKey}/workitems/${item.id}`} className="link shrink-0">
        {item.id}
      </Link>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      {label ? <span className="shrink-0 text-[12px] text-[color:var(--text-secondary)]">{label}</span> : null}
      <span className="w-24 shrink-0">
        <StateLabel state={item.state} />
      </span>
      {onRemove ? (
        <button type="button" onClick={onRemove} className="command-button h-6 w-6 justify-center px-0" aria-label="Remove link">
          <XMarkIcon className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
}

function AddLinkForm({ itemId, itemType, onDone }: { itemId: number; itemType: WorkItemType; onDone: () => void }) {
  const [target, setTarget] = useState('');
  const [linkType, setLinkType] = useState(ALLOWED_PARENTS[itemType].length ? 'parent' : CHILD_TYPE[itemType] ? 'child' : 'related');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const options = [
    ...(ALLOWED_PARENTS[itemType].length ? [{ value: 'parent', label: 'Parent' }] : []),
    ...(CHILD_TYPE[itemType] ? [{ value: 'child', label: 'Child' }] : []),
    { value: 'related', label: 'Related' },
    { value: 'blocks', label: 'Successor (this blocks it)' },
    { value: 'blocked_by', label: 'Predecessor (it blocks this)' },
    { value: 'duplicates', label: 'Duplicate' },
    { value: 'duplicate_of', label: 'Duplicate of' },
    { value: 'tests', label: 'Tests' },
    { value: 'tested_by', label: 'Tested by' },
  ];
  const submit = async () => {
    if (!target.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await workAPI.addLink(itemId, target.trim(), linkType);
      setTarget('');
      onDone();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not add the link'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card mb-3 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Link type" className="w-56">
          <select value={linkType} onChange={(event) => setLinkType(event.target.value)} className="h-8 w-full px-2 text-[13px]">
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Work item ID or key" className="w-48">
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            onKeyDown={(event) => event.key === 'Enter' && void submit()}
            placeholder="e.g. 42"
            className="h-8 w-full px-2 text-[13px]"
          />
        </Field>
        <button type="button" className="button-primary h-8 px-3 text-[13px]" disabled={busy || !target.trim()} onClick={() => void submit()}>
          Add link
        </button>
      </div>
      {error ? <div className="mt-2 text-[13px] text-[color:var(--status-error)]">{error}</div> : null}
    </div>
  );
}

function LinksTab({ item, onChanged, onAddChild, canEdit }: { item: WorkItem; onChanged: () => void; onAddChild?: () => void; canEdit: boolean }) {
  const [links, setLinks] = useState<WorkItemLinks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    workAPI.links(item.id).then(setLinks).catch((caught) => setError(errorMessage(caught, 'Could not load links')));
  }, [item.id]);
  useEffect(load, [load, item.parent_id, item.child_count]);

  const unparent = async (child: WorkItem) => {
    await workAPI.update(child.id, { parent_id: null });
    load();
    onChanged();
  };

  if (error) return <MessageBar>{error}</MessageBar>;
  if (!links) return <Spinner label="Loading links" />;
  return (
    <div className="max-w-4xl">
      <div className={canEdit ? 'mb-3 flex gap-2' : 'hidden'}>
        <button type="button" className="command-button" onClick={() => setAdding((value) => !value)}>
          <LinkIcon className="h-4 w-4" /> Add link
        </button>
        {onAddChild && CHILD_TYPE[item.type] ? (
          <button type="button" className="command-button" onClick={onAddChild}>
            <PlusIcon className="h-4 w-4" /> New child {CHILD_TYPE[item.type]}
          </button>
        ) : null}
      </div>
      {adding ? (
        <AddLinkForm
          itemId={item.id}
          itemType={item.type}
          onDone={() => {
            setAdding(false);
            load();
            onChanged();
          }}
        />
      ) : null}
      <Section title="Parent">
        {links.parent ? (
          <LinkRow item={links.parent} onRemove={!canEdit ? undefined : async () => {
            await workAPI.update(item.id, { parent_id: null });
            load();
            onChanged();
          }} />
        ) : (
          <p className="text-[13px] text-[color:var(--text-secondary)]">No parent.</p>
        )}
      </Section>
      <Section title={`Child (${links.children.length})`}>
        {links.children.length ? (
          links.children.map((child) => <LinkRow key={child.id} item={child} onRemove={canEdit ? () => void unparent(child) : undefined} />)
        ) : (
          <p className="text-[13px] text-[color:var(--text-secondary)]">No children.</p>
        )}
      </Section>
      <Section title={`Related work (${links.related.length})`}>
        {links.related.length ? (
          links.related.map((link) => (
            <LinkRow
              key={link.link_id}
              item={link.item}
              label={link.link_type}
              onRemove={!canEdit ? undefined : async () => {
                await workAPI.removeLink(item.id, link.link_id);
                load();
              }}
            />
          ))
        ) : (
          <p className="text-[13px] text-[color:var(--text-secondary)]">No related work.</p>
        )}
      </Section>
    </div>
  );
}

interface AttachmentRow {
  attachment_id: number;
  filename: string;
  file_size: number;
  uploaded_by: string;
  created_at: string;
}

function AttachmentsTab({ itemId, canEdit }: { itemId: number; canEdit: boolean }) {
  const [rows, setRows] = useState<AttachmentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = useCallback(() => {
    attachmentAPI
      .getByIssue(itemId)
      .then((response) => setRows(response.data))
      .catch((caught) => setError(errorMessage(caught, 'Could not load attachments')));
  }, [itemId]);
  useEffect(load, [load]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    try {
      for (const file of Array.from(files)) await attachmentAPI.upload(itemId, file);
      load();
    } catch (caught) {
      setError(errorMessage(caught, 'Upload failed'));
    }
  };

  const download = async (row: AttachmentRow) => {
    const response = await attachmentAPI.download(row.attachment_id);
    const url = URL.createObjectURL(response.data as Blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = row.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const size = (bytes: number) => (bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

  return (
    <div className="max-w-3xl">
      <input ref={input} type="file" multiple className="hidden" onChange={(event) => void upload(event.target.files)} />
      <button type="button" className={canEdit ? 'command-button mb-3' : 'hidden'} onClick={() => input.current?.click()}>
        <PaperClipIcon className="h-4 w-4" /> Add attachment
      </button>
      {error ? <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar> : null}
      {!rows ? (
        <Spinner label="Loading attachments" />
      ) : rows.length === 0 ? (
        <p className="text-[13px] text-[color:var(--text-secondary)]">No attachments. Add specs, screenshots, or logs here.</p>
      ) : (
        <table className="ado-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Added by</th>
              <th>Date</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.attachment_id}>
                <td>
                  <button type="button" className="link" onClick={() => void download(row)}>
                    {row.filename}
                  </button>
                </td>
                <td>{size(row.file_size)}</td>
                <td>{row.uploaded_by}</td>
                <td>{relativeTime(row.created_at)}</td>
                <td className="whitespace-nowrap text-right">
                  <button type="button" className="command-button h-7 w-7 justify-center px-0" onClick={() => void download(row)} aria-label="Download">
                    <ArrowDownTrayIcon className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    className={canEdit ? 'command-button h-7 w-7 justify-center px-0' : 'hidden'}
                    aria-label="Delete attachment"
                    onClick={async () => {
                      await attachmentAPI.delete(row.attachment_id);
                      load();
                    }}
                  >
                    <TrashIcon className="h-4 w-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------
 * The form
 * ---------------------------------------------------------------------- */

export function WorkItemForm({
  itemId,
  defaults,
  variant = 'page',
  onClose,
  onSaved,
  onDeleted,
  onCreateChild,
}: {
  itemId: number | null;
  defaults?: NewItemDefaults;
  variant?: 'page' | 'dialog';
  onClose?: () => void;
  onSaved?: (item: WorkItem, created: boolean) => void;
  onDeleted?: (id: number) => void;
  onCreateChild?: (parent: WorkItem, type: WorkItemType) => void;
}) {
  const { projectKey, project, areas, iterations, people, rootIteration } = useProject();
  const { user } = useAuth();
  const rootArea = areas.find((area) => area.parent_id === null)?.id ?? null;

  const [item, setItem] = useState<WorkItem | null>(null);
  const [base, setBase] = useState<Draft | null>(null);
  const [draft, setDraft] = useState<Draft | null>(
    itemId === null && defaults ? blankDraft(defaults, rootArea, rootIteration?.id ?? null) : null,
  );
  const [tab, setTab] = useState<'details' | 'history' | 'links' | 'attachments'>('details');
  const [error, setError] = useState<string | null>(null);
  // Someone else saved this item after it was opened; saving again would overwrite them.
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [parentItem, setParentItem] = useState<WorkItem | null>(null);
  const [parentInput, setParentInput] = useState('');
  const [editingParent, setEditingParent] = useState(false);
  const [historyKey, setHistoryKey] = useState(0);

  const load = useCallback(async () => {
    if (itemId === null) return;
    try {
      const loaded = await workAPI.item(itemId);
      setItem(loaded);
      const fresh = draftFrom(loaded);
      setBase(fresh);
      setDraft(fresh);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not load the work item'));
    }
  }, [itemId]);

  useEffect(() => {
    void load();
  }, [load]);

  // New items pick up classification once the project context has loaded.
  useEffect(() => {
    if (itemId !== null || !defaults) return;
    setDraft((current) =>
      current
        ? {
            ...current,
            area_id: current.area_id ?? defaults.area_id ?? rootArea,
            iteration_id: current.iteration_id ?? defaults.iteration_id ?? rootIteration?.id ?? null,
          }
        : current,
    );
  }, [itemId, defaults, rootArea, rootIteration]);

  useEffect(() => {
    const parentId = draft?.parent_id;
    if (!parentId) {
      setParentItem(null);
      return;
    }
    if (parentItem?.id === parentId) return;
    workAPI.item(parentId).then(setParentItem).catch(() => setParentItem(null));
  }, [draft?.parent_id, parentItem?.id]);

  const patch = useMemo(() => (draft ? toPatch(draft, base) : {}), [draft, base]);
  const dirty = itemId === null ? Boolean(draft?.title.trim()) : Object.keys(patch).length > 0;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => (current ? { ...current, [key]: value } : current));

  const save = useCallback(
    async (closeAfter: boolean) => {
      if (!draft || saving) return;
      if (!draft.title.trim()) {
        setError('A title is required.');
        return;
      }
      setSaving(true);
      setError(null);
      try {
        let saved: WorkItem;
        const created = itemId === null && !item;
        if (created) {
          saved = await workAPI.create(projectKey, { ...(toPatch(draft, null) as WorkItemPatch), type: draft.type, title: draft.title.trim() });
        } else {
          // Send the revision this form was opened at; the API refuses a stale one.
          saved = await workAPI.update((item ?? { id: itemId! }).id, { ...patch, rev: item?.rev });
        }
        setItem(saved);
        const fresh = draftFrom(saved);
        setBase(fresh);
        setDraft(fresh);
        setHistoryKey((value) => value + 1);
        onSaved?.(saved, created);
        toast(`${saved.type} ${saved.id} ${created ? 'created' : 'saved'}`);
        if (closeAfter) onClose?.();
      } catch (caught) {
        setConflict((caught as { response?: { status?: number } })?.response?.status === 409);
        setError(errorMessage(caught, 'Could not save'));
      } finally {
        setSaving(false);
      }
    },
    [draft, saving, itemId, item, patch, projectKey, onSaved, onClose],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (dirty) void save(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dirty, save]);

  if (error && !draft) return <div className="p-6"><MessageBar>{error}</MessageBar></div>;
  if (!draft) return <FormSkeleton />;

  const type = draft.type;
  const states = STATES_BY_TYPE[type];
  const sortedIterations = [...iterations].sort((a, b) => a.path.localeCompare(b.path));
  const sortedAreas = [...areas].sort((a, b) => a.path.localeCompare(b.path));
  const current = item;
  const isOwner = Boolean(
    current && user && (current.assigned_to?.username === user.username || current.created_by?.username === user.username),
  );
  const canEdit = project?.can_edit !== false || isOwner;
  const effortType = type === 'Task' || type === 'Bug';

  const applyParent = async () => {
    const value = parentInput.trim();
    if (!value) {
      set('parent_id', null);
      setEditingParent(false);
      return;
    }
    try {
      const id = Number(value.replace(/^#/, ''));
      const found = await workAPI.item(id);
      if (!ALLOWED_PARENTS[type].includes(found.type)) {
        setError(`A ${type} can only be a child of: ${ALLOWED_PARENTS[type].join(', ') || 'nothing'} (${found.id} is a ${found.type}).`);
        return;
      }
      setParentItem(found);
      set('parent_id', found.id);
      setEditingParent(false);
      setParentInput('');
    } catch {
      setError(`Work item ${value} was not found.`);
    }
  };

  const header = (
    <div className="border-b border-[color:var(--line)] bg-[color:var(--surface)]" style={typeStripe(type)}>
      <div className="flex items-center gap-2 px-5 pt-3 text-[12px] font-semibold uppercase tracking-wide text-[color:var(--text-secondary)]">
        <TypeIcon type={type} />
        {itemId === null && !item ? (
          <select value={type} onChange={(event) => set('type', event.target.value as WorkItemType)} className="h-6 px-1 text-[12px] font-semibold uppercase">
            {WORK_ITEM_TYPES.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        ) : (
          <span>
            {type} {current?.id}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1 normal-case tracking-normal">
          {dirty ? <span className="mr-2 text-[12px] font-normal text-[color:var(--text-secondary)]">Unsaved changes</span> : null}
          {!canEdit ? (
            <span className="ado-pill mr-1">Read-only</span>
          ) : variant === 'dialog' ? (
            <button type="button" className="button-primary h-8 px-3 text-[13px]" disabled={!dirty || saving} onClick={() => void save(true)}>
              {saving ? 'Saving…' : 'Save & Close'}
            </button>
          ) : null}
          <button
            type="button"
            className={`${!canEdit ? 'hidden' : variant === 'dialog' ? 'button-secondary' : 'button-primary'} h-8 px-3 text-[13px]`}
            disabled={!dirty || saving || !canEdit}
            onClick={() => void save(false)}
            title="Save (Ctrl+S)"
          >
            {saving && variant !== 'dialog' ? 'Saving…' : 'Save'}
          </button>
          {current ? (
            <Menu
              align="right"
              trigger={(toggle) => (
                <button type="button" onClick={toggle} className="command-button h-8 w-8 justify-center px-0" aria-label="More actions">
                  <EllipsisHorizontalIcon className="h-5 w-5" />
                </button>
              )}
            >
              {(close) => (
                <>
                  {variant === 'dialog' ? (
                    <Link href={`/projects/${projectKey}/workitems/${current.id}`} className="menu-item" onClick={close}>
                      <ArrowTopRightOnSquareIcon className="h-4 w-4" /> Open full page
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      void navigator.clipboard?.writeText(`${window.location.origin}/projects/${projectKey}/workitems/${current.id}`);
                      close();
                    }}
                  >
                    <LinkIcon className="h-4 w-4" /> Copy link
                  </button>
                  {CHILD_TYPE[type] && onCreateChild && canEdit ? (
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        close();
                        onCreateChild(current, CHILD_TYPE[type]!);
                      }}
                    >
                      <PlusIcon className="h-4 w-4" /> New child {CHILD_TYPE[type]}
                    </button>
                  ) : null}
                  {canEdit ? (
                    <>
                      <div className="menu-divider" />
                      <button
                        type="button"
                        className="menu-item text-[color:var(--status-error)]"
                        onClick={() => {
                          close();
                          setConfirmDelete(true);
                        }}
                      >
                        <TrashIcon className="h-4 w-4" /> Delete
                      </button>
                    </>
                  ) : null}
                </>
              )}
            </Menu>
          ) : null}
          {variant === 'dialog' && onClose ? (
            <button type="button" onClick={onClose} className="command-button h-8 w-8 justify-center px-0" aria-label="Close">
              <XMarkIcon className="h-5 w-5" />
            </button>
          ) : null}
        </div>
      </div>

      <div className="px-5 pt-1">
        <input
          value={draft.title}
          onChange={(event) => set('title', event.target.value)}
          placeholder="Enter title"
          autoFocus={itemId === null}
          disabled={!canEdit}
          className="ghost-input h-10 w-full px-2 text-[20px] font-semibold"
          aria-label="Title"
        />
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2">
        <IdentityPicker value={draft.assigned_to} onChange={(person) => set('assigned_to', person)} suggestions={people} className="w-56" disabled={!canEdit} />
        {current ? (
          <span className="inline-flex items-center gap-1 text-[13px] text-[color:var(--text-secondary)]">
            <ChatBubbleLeftIcon className="h-4 w-4" /> {current.comment_count}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <TagEditor tags={draft.tags} onChange={(tags) => set('tags', tags)} disabled={!canEdit} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-x-6 gap-y-2 px-5 pb-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="State">
          <div className="relative">
            <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2">
              <StateDot state={draft.state} />
            </span>
            <select value={draft.state} onChange={(event) => set('state', event.target.value as WorkItemState)} disabled={!canEdit} className="ghost-field h-8 w-full pl-6 pr-2 text-[13px]">
              {states.map((state) => (
                <option key={state} value={state}>
                  {state}
                </option>
              ))}
            </select>
          </div>
        </Field>
        <Field label="Reason">
          <div className="flex h-8 items-center px-2 text-[13px] text-[color:var(--text-secondary)]" title="Set automatically from the state">
            {current && draft.state === base?.state ? current.reason : draft.state === 'New' ? 'New' : 'Set when you save'}
          </div>
        </Field>
        <Field label="Area">
          <select value={draft.area_id ?? ''} onChange={(event) => set('area_id', Number(event.target.value))} disabled={!canEdit} className="ghost-field h-8 w-full px-2 text-[13px]">
            {sortedAreas.map((area) => (
              <option key={area.id} value={area.id}>
                {area.path}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Iteration">
          <select value={draft.iteration_id ?? ''} onChange={(event) => set('iteration_id', Number(event.target.value))} disabled={!canEdit} className="ghost-field h-8 w-full px-2 text-[13px]">
            {sortedIterations.map((iteration) => (
              <option key={iteration.id} value={iteration.id}>
                {iteration.path}
                {iteration.is_current ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="flex gap-1 px-4">
        {(['details', 'history', 'links', 'attachments'] as const).map((name) => (
          <button
            key={name}
            type="button"
            className="pivot"
            data-selected={tab === name}
            disabled={!current && name !== 'details'}
            onClick={() => setTab(name)}
            style={!current && name !== 'details' ? { opacity: 0.4 } : undefined}
          >
            {name === 'details' ? 'Details' : name === 'history' ? 'History' : name === 'links' ? `Links${current ? ` (${current.child_count + (current.parent_id ? 1 : 0)})` : ''}` : 'Attachments'}
          </button>
        ))}
      </div>
    </div>
  );

  const details = (
    <div className="grid grid-cols-1 gap-6 px-5 py-4 xl:grid-cols-[minmax(0,1fr)_280px_280px]">
      <div className="min-w-0">
        <Section title={type === 'Bug' ? 'Repro Steps' : 'Description'}>
          {type === 'Bug' ? (
            <MarkdownField key={`repro-${historyKey}`} label="Repro Steps" disabled={!canEdit} value={draft.repro_steps} onChange={(value) => set('repro_steps', value)} projectKey={projectKey} placeholder="Click to add steps to reproduce, expected and actual results" />
          ) : (
            <MarkdownField key={`desc-${historyKey}`} label="Description" disabled={!canEdit} value={draft.description} onChange={(value) => set('description', value)} projectKey={projectKey} placeholder="Click to add a description" />
          )}
        </Section>
        {type === 'Bug' ? (
          <Section title="System Info">
            <MarkdownField key={`sys-${historyKey}`} label="System Info" disabled={!canEdit} value={draft.description} onChange={(value) => set('description', value)} projectKey={projectKey} minRows={3} placeholder="Click to add environment, versions, logs" />
          </Section>
        ) : null}
        {type === 'User Story' || type === 'Feature' || type === 'Epic' ? (
          <Section title="Acceptance Criteria">
            <MarkdownField
              key={`ac-${historyKey}`}
              label="Acceptance Criteria"
              disabled={!canEdit}
              value={draft.acceptance_criteria}
              onChange={(value) => set('acceptance_criteria', value)}
              projectKey={projectKey}
              minRows={4}
              placeholder="Click to add acceptance criteria"
            />
          </Section>
        ) : null}
        {current ? <Discussion itemId={current.id} projectKey={projectKey} canEdit={canEdit} /> : null}
      </div>

      <div>
        <Section title="Planning">
          <div className="space-y-3">
            {type === 'Task' ? null : (
              <NumberField label={isPlanningType(type) ? 'Effort' : 'Story Points'} value={draft.story_points} onChange={(value) => set('story_points', value)} disabled={!canEdit} />
            )}
            <SelectField
              label="Priority"
              value={draft.priority ? String(draft.priority) : ''}
              onChange={(value) => set('priority', value ? Number(value) : null)}
              options={PRIORITIES.map((priority) => String(priority))}
              disabled={!canEdit}
            />
            {type === 'Bug' ? <SelectField label="Severity" value={draft.severity} onChange={(value) => set('severity', value)} options={SEVERITIES} disabled={!canEdit} /> : null}
            {type === 'Task' ? <SelectField label="Activity" value={draft.activity} onChange={(value) => set('activity', value)} options={ACTIVITIES} disabled={!canEdit} /> : null}
            {type !== 'Task' && type !== 'Bug' ? (
              <>
                <SelectField label="Risk" value={draft.risk} onChange={(value) => set('risk', value)} options={RISKS} disabled={!canEdit} />
                <SelectField label="Value Area" value={draft.value_area} onChange={(value) => set('value_area', value)} options={VALUE_AREAS} disabled={!canEdit} />
              </>
            ) : null}
            {isPlanningType(type) ? (
              <>
                <DateField label="Start Date" value={draft.start_date} onChange={(value) => set('start_date', value)} disabled={!canEdit} />
                <DateField label="Target Date" value={draft.target_date} onChange={(value) => set('target_date', value)} disabled={!canEdit} />
              </>
            ) : (
              <DateField label="Due Date" value={draft.due_date} onChange={(value) => set('due_date', value)} disabled={!canEdit} />
            )}
          </div>
        </Section>
        {effortType ? (
          <Section title="Effort (Hours)">
            <div className="space-y-3">
              <NumberField label="Original Estimate" value={draft.original_estimate} onChange={(value) => set('original_estimate', value)} disabled={!canEdit} />
              <NumberField label="Remaining" value={draft.remaining_work} onChange={(value) => set('remaining_work', value)} disabled={!canEdit} />
              <NumberField label="Completed" value={draft.completed_work} onChange={(value) => set('completed_work', value)} disabled={!canEdit} />
            </div>
          </Section>
        ) : null}
      </div>

      <div>
        <Section
          title="Related Work"
          actions={
            current ? (
              <button type="button" className="link text-[12px]" onClick={() => setTab('links')}>
                Manage
              </button>
            ) : null
          }
        >
          <div className="mb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">Parent</div>
          {editingParent ? (
            <div className="flex gap-1">
              <input
                autoFocus
                value={parentInput}
                onChange={(event) => setParentInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void applyParent();
                  if (event.key === 'Escape') setEditingParent(false);
                }}
                placeholder="Parent ID (blank to clear)"
                className="h-8 min-w-0 flex-1 px-2 text-[13px]"
              />
              <button type="button" className="button-secondary h-8 px-2 text-[13px]" onClick={() => void applyParent()}>
                Set
              </button>
            </div>
          ) : parentItem ? (
            <div className="flex items-center gap-2 text-[13px]">
              <TypeIcon type={parentItem.type} />
              <Link href={`/projects/${projectKey}/workitems/${parentItem.id}`} className="link">
                {parentItem.id}
              </Link>
              <span className="min-w-0 flex-1 truncate">{parentItem.title}</span>
              {canEdit && ALLOWED_PARENTS[type].length ? (
                <button type="button" className="command-button h-6 w-6 justify-center px-0" aria-label="Change parent" onClick={() => setEditingParent(true)}>
                  <EllipsisHorizontalIcon className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          ) : ALLOWED_PARENTS[type].length && canEdit ? (
            <button type="button" className="link text-[13px]" onClick={() => setEditingParent(true)}>
              + Add parent ({ALLOWED_PARENTS[type].join(' or ')})
            </button>
          ) : (
            <p className="text-[13px] text-[color:var(--text-secondary)]">{type === 'Epic' ? 'Epics sit at the top of the hierarchy.' : 'None'}</p>
          )}
          {current ? (
            <div className="mt-3">
              <div className="mb-1 text-[12px] font-semibold text-[color:var(--text-secondary)]">Children</div>
              <p className="text-[13px]">
                {current.child_count ? (
                  <button type="button" className="link" onClick={() => setTab('links')}>
                    {current.child_count} child item{current.child_count === 1 ? '' : 's'}
                  </button>
                ) : (
                  <span className="text-[color:var(--text-secondary)]">None</span>
                )}
                {CHILD_TYPE[type] && onCreateChild && canEdit ? (
                  <>
                    {' · '}
                    <button type="button" className="link" onClick={() => onCreateChild(current, CHILD_TYPE[type]!)}>
                      + {CHILD_TYPE[type]}
                    </button>
                  </>
                ) : null}
              </p>
            </div>
          ) : null}
        </Section>
        {current ? (
          <Section title="Details">
            <dl className="space-y-1.5 text-[13px]">
              <div className="flex justify-between gap-2">
                <dt className="text-[color:var(--text-secondary)]">Created by</dt>
                <dd className="truncate">
                  <PersonLabel person={current.created_by} size={18} />
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[color:var(--text-secondary)]">Created</dt>
                <dd>{formatDate(current.created_at)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[color:var(--text-secondary)]">Last changed</dt>
                <dd>{relativeTime(current.changed_at)}</dd>
              </div>
              {current.closed_at ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-[color:var(--text-secondary)]">Closed</dt>
                  <dd>{formatDate(current.closed_at)}</dd>
                </div>
              ) : null}
            </dl>
          </Section>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className={variant === 'dialog' ? 'flex max-h-[calc(100vh-48px)] flex-col' : ''}>
      <div className={variant === 'dialog' ? 'shrink-0' : 'sticky top-[var(--header-height)] z-10'}>{header}</div>
      {!canEdit ? (
        <div className="px-5 pt-3">
          <MessageBar kind="info">You have read-only access to this project. Ask a project administrator for the Contributor role to make changes.</MessageBar>
        </div>
      ) : null}
      {error ? (
        <div className="px-5 pt-3">
          <MessageBar
            onDismiss={() => {
              setError(null);
              setConflict(false);
            }}
          >
            {error}
            {conflict ? (
              <>
                {' '}
                <button
                  type="button"
                  className="link font-semibold"
                  onClick={() => {
                    setError(null);
                    setConflict(false);
                    void load();
                  }}
                >
                  Reload their version
                </button>{' '}
                (your unsaved changes here will be discarded)
              </>
            ) : null}
          </MessageBar>
        </div>
      ) : null}
      <div className={variant === 'dialog' ? 'min-h-0 flex-1 overflow-y-auto' : ''}>
        {tab === 'details' ? details : null}
        {tab === 'history' && current ? (
          <div className="px-5 py-4">
            <HistoryTab key={historyKey} itemId={current.id} />
          </div>
        ) : null}
        {tab === 'links' && current ? (
          <div className="px-5 py-4">
            <LinksTab
              canEdit={canEdit}
              item={current}
              onChanged={() => void load()}
              onAddChild={onCreateChild && CHILD_TYPE[type] && canEdit ? () => onCreateChild(current, CHILD_TYPE[type]!) : undefined}
            />
          </div>
        ) : null}
        {tab === 'attachments' && current ? (
          <div className="px-5 py-4">
            <AttachmentsTab itemId={current.id} canEdit={canEdit} />
          </div>
        ) : null}
      </div>

      {confirmDelete && current ? (
        <ConfirmDialog
          title={`Delete ${current.type} ${current.id}?`}
          message={
            <>
              <strong>{current.title}</strong> moves to the recycle bin, where it can be restored from Work items › Recycle bin.
              {current.child_count ? ` Its ${current.child_count} child item(s) stay where they are.` : ''}
            </>
          }
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            try {
              await workAPI.remove(current.id);
              setConfirmDelete(false);
              onDeleted?.(current.id);
              toastDeleted([current]);
            } catch (caught) {
              setConfirmDelete(false);
              setError(errorMessage(caught, 'Could not delete'));
            }
          }}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------
 * Dialog host: open any work item, or a new one, over the current hub.
 * ---------------------------------------------------------------------- */

export type WorkItemDialogTarget = { id: number } | { defaults: NewItemDefaults } | null;

export function WorkItemDialog({
  target,
  onClose,
  onChanged,
}: {
  target: WorkItemDialogTarget;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [stack, setStack] = useState<WorkItemDialogTarget[]>([]);
  useEffect(() => setStack(target ? [target] : []), [target]);
  const top = stack[stack.length - 1] ?? null;

  useEffect(() => {
    if (!top) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [top, onClose]);

  if (!top) return null;
  const key = 'id' in top ? `id-${top.id}` : `new-${top.defaults.type}-${top.defaults.parent_id ?? ''}-${stack.length}`;
  return (
    <div className="fixed inset-0 z-[55] flex items-start justify-center dialog-scrim bg-black/40 p-0 sm:p-6" onMouseDown={onClose}>
      <div className="dialog-surface h-full w-full max-w-[1280px] overflow-hidden sm:h-auto" onMouseDown={(event) => event.stopPropagation()}>
        <WorkItemForm
          key={key}
          itemId={'id' in top ? top.id : null}
          defaults={'defaults' in top ? top.defaults : undefined}
          variant="dialog"
          onClose={() => {
            if (stack.length > 1) setStack((previous) => previous.slice(0, -1));
            else onClose();
          }}
          onSaved={(saved, created) => {
            onChanged();
            if (created) setStack((previous) => [...previous.slice(0, -1), { id: saved.id }]);
          }}
          onDeleted={() => {
            onChanged();
            onClose();
          }}
          onCreateChild={(parent, type) =>
            setStack((previous) => [...previous, { defaults: { type, parent_id: parent.id, iteration_id: parent.iteration_id, area_id: parent.area_id } }])
          }
        />
      </div>
    </div>
  );
}
