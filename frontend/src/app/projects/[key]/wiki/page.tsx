'use client';

import { toast } from '@/lib/toast';
import { DocumentSkeleton } from '@/components/work/Skeletons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, DocumentTextIcon, PencilIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { WikiPage, WikiPageSummary, errorMessage, relativeTime, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader } from '@/components/work/HubHeader';
import { Markdown, MarkdownEditor } from '@/components/work/Markdown';
import { ConfirmDialog, EmptyState, Menu, MessageBar } from '@/components/work/ui';

function homeTemplate(projectName: string): string {
  return `# ${projectName}

## Overview
What this project delivers and why it matters.

## Team
| Role | Person |
| --- | --- |
| Product owner | |
| Tech lead | |

## Links
- Repository:
- Environments:
- Design files:

## Working agreements
- Sprint length: 2 weeks
- Definition of done:
  - [ ] Code reviewed
  - [ ] Tests passing
  - [ ] Deployed to staging
`;
}

function setPageInUrl(id: number | null) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('page', String(id));
  else url.searchParams.delete('page');
  window.history.replaceState(null, '', url.toString());
}

export default function WikiPageView() {
  const { projectKey, project } = useProject();
  const [pages, setPages] = useState<WikiPageSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [page, setPage] = useState<WikiPage | null>(null);
  const [editing, setEditing] = useState<{ title: string; content: string; parent_id: number | null; isNew: boolean } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loadPages = useCallback(async () => {
    try {
      const rows = await workAPI.wikiPages(projectKey);
      setPages(rows);
      return rows;
    } catch (caught) {
      setError(errorMessage(caught, 'Could not load the wiki'));
      return [];
    }
  }, [projectKey]);

  useEffect(() => {
    void loadPages().then((rows) => {
      const requested = Number(new URLSearchParams(window.location.search).get('page'));
      const first = rows.find((row) => row.id === requested) ?? rows.find((row) => row.parent_id === null);
      if (first) setSelectedId(first.id);
    });
  }, [loadPages]);

  useEffect(() => {
    if (!selectedId) {
      setPage(null);
      return;
    }
    setPageInUrl(selectedId);
    workAPI
      .wikiPage(selectedId)
      .then(setPage)
      .catch((caught) => setError(errorMessage(caught, 'Could not open the page')));
  }, [selectedId]);

  const tree = useMemo(() => {
    const map = new Map<number | null, WikiPageSummary[]>();
    for (const row of pages ?? []) {
      const list = map.get(row.parent_id) ?? [];
      list.push(row);
      map.set(row.parent_id, list);
    }
    map.forEach((list) => list.sort((a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title)));
    return map;
  }, [pages]);

  const breadcrumb = useMemo(() => {
    const byId = new Map((pages ?? []).map((row) => [row.id, row]));
    const trail: WikiPageSummary[] = [];
    let current = page ? byId.get(page.id) : undefined;
    while (current) {
      trail.unshift(current);
      current = current.parent_id ? byId.get(current.parent_id) : undefined;
    }
    return trail;
  }, [pages, page]);

  const save = async () => {
    if (!editing || !editing.title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      let saved: WikiPage;
      if (editing.isNew) {
        saved = await workAPI.createWikiPage(projectKey, { title: editing.title.trim(), content: editing.content, parent_id: editing.parent_id });
      } else {
        saved = await workAPI.updateWikiPage(page!.id, { title: editing.title.trim(), content: editing.content });
      }
      setEditing(null);
      toast(`Page "${saved.title}" ${editing.isNew ? 'created' : 'saved'}`);
      await loadPages();
      setSelectedId(saved.id);
      setPage(saved);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not save the page'));
    } finally {
      setSaving(false);
    }
  };

  const renderTree = (parent: number | null, depth: number) =>
    (tree.get(parent) ?? []).map((row) => {
      const kids = tree.get(row.id) ?? [];
      const open = !collapsed.has(row.id);
      return (
        <div key={row.id}>
          <div className="hub-item group pr-1" data-selected={row.id === selectedId} style={{ paddingLeft: 8 + depth * 16, minHeight: 30, fontSize: 13 }}>
            {kids.length ? (
              <button
                type="button"
                className="shrink-0"
                aria-label={open ? 'Collapse' : 'Expand'}
                onClick={() =>
                  setCollapsed((current) => {
                    const next = new Set(current);
                    if (next.has(row.id)) next.delete(row.id);
                    else next.add(row.id);
                    return next;
                  })
                }
              >
                {open ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
              </button>
            ) : (
              <DocumentTextIcon className="h-3.5 w-3.5 shrink-0 text-[color:var(--text-secondary)]" />
            )}
            <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => { setEditing(null); setSelectedId(row.id); }}>
              {row.title}
            </button>
            <button
              type="button"
              className="command-button h-6 w-6 shrink-0 justify-center px-0 opacity-0 group-hover:opacity-100"
              aria-label={`Add sub-page under ${row.title}`}
              title="Add sub-page"
              onClick={() => setEditing({ title: '', content: '', parent_id: row.id, isNew: true })}
            >
              <PlusIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          {open ? renderTree(row.id, depth + 1) : null}
        </div>
      );
    });

  return (
    <>
      <HubHeader
        title="Wiki"
        titleAddon={<span className="text-[13px] text-[color:var(--text-secondary)]">{project?.name} wiki</span>}
        actions={
          <button type="button" className="button-primary inline-flex h-8 items-center gap-1 px-3 text-[13px]" onClick={() => setEditing({ title: '', content: '', parent_id: null, isNew: true })}>
            <PlusIcon className="h-4 w-4" /> New page
          </button>
        }
      />
      {error ? (
        <div className="px-4 pt-3 sm:px-6">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}
      {!pages ? (
        <div className="px-6 py-6">
          <DocumentSkeleton label="Loading wiki" />
        </div>
      ) : pages.length === 0 && !editing ? (
        <EmptyState
          title="This project has no wiki yet"
          action={
            <button
              type="button"
              className="button-primary h-8 px-4 text-[13px]"
              onClick={() => setEditing({ title: 'Home', content: homeTemplate(project?.name ?? projectKey), parent_id: null, isNew: true })}
            >
              Create project wiki
            </button>
          }
        >
          Keep the project&apos;s goals, decisions, runbooks, environments and onboarding notes here, next to the work.
        </EmptyState>
      ) : (
        <div className="flex flex-col md:flex-row">
          <nav className="w-full shrink-0 border-r border-[color:var(--line)] bg-[color:var(--surface-alt)] py-2 md:min-h-[calc(100vh-150px)] md:w-[260px]" aria-label="Wiki pages">
            {renderTree(null, 0)}
          </nav>
          <article className="min-w-0 flex-1 px-5 py-4 sm:px-8">
            {editing ? (
              <div className="max-w-5xl">
                <div className="mb-2 text-[12px] text-[color:var(--text-secondary)]">
                  {editing.isNew ? (editing.parent_id ? `New sub-page under "${pages.find((row) => row.id === editing.parent_id)?.title}"` : 'New page') : 'Editing page'}
                </div>
                <input
                  autoFocus
                  value={editing.title}
                  onChange={(event) => setEditing({ ...editing, title: event.target.value })}
                  placeholder="Page title"
                  className="mb-3 h-10 w-full px-2 text-[20px] font-semibold"
                />
                <MarkdownEditor value={editing.content} onChange={(content) => setEditing({ ...editing, content })} projectKey={projectKey} minRows={18} placeholder="Write in markdown…" />
                <div className="mt-3 flex gap-2">
                  <button type="button" className="button-primary h-8 px-4 text-[13px]" disabled={saving || !editing.title.trim()} onClick={() => void save()}>
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                  <button type="button" className="button-secondary h-8 px-4 text-[13px]" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : page ? (
              <div className="max-w-5xl">
                <div className="mb-1 flex flex-wrap items-center gap-1 text-[12px] text-[color:var(--text-secondary)]">
                  {breadcrumb.map((row, index) => (
                    <span key={row.id}>
                      {index > 0 ? ' / ' : ''}
                      <button type="button" className="hover:underline" onClick={() => setSelectedId(row.id)}>
                        {row.title}
                      </button>
                    </span>
                  ))}
                </div>
                <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-[color:var(--line)] pb-3">
                  <div>
                    <h2 className="text-[28px] font-semibold leading-9">{page.title}</h2>
                    <div className="text-[12px] text-[color:var(--text-secondary)]">
                      Last edited by {page.updated_by?.display_name ?? 'someone'} {relativeTime(page.updated_at)}
                    </div>
                  </div>
                  <div className="flex gap-1">
                    <button type="button" className="button-secondary inline-flex h-8 items-center gap-1 px-3 text-[13px]" onClick={() => setEditing({ title: page.title, content: page.content, parent_id: page.parent_id, isNew: false })}>
                      <PencilIcon className="h-4 w-4" /> Edit
                    </button>
                    <Menu
                      align="right"
                      trigger={(toggle) => (
                        <button type="button" className="command-button h-8" onClick={toggle} aria-label="More page actions">
                          •••
                        </button>
                      )}
                    >
                      {(close) => (
                        <>
                          <button type="button" className="menu-item" onClick={() => { close(); setEditing({ title: '', content: '', parent_id: page.id, isNew: true }); }}>
                            <PlusIcon className="h-4 w-4" /> Add sub-page
                          </button>
                          {page.parent_id ? (
                            <button
                              type="button"
                              className="menu-item"
                              onClick={async () => {
                                close();
                                await workAPI.updateWikiPage(page.id, { move_to_root: true });
                                await loadPages();
                              }}
                            >
                              Move to top level
                            </button>
                          ) : null}
                          <div className="menu-divider" />
                          <button type="button" className="menu-item text-[color:var(--status-error)]" onClick={() => { close(); setConfirmDelete(true); }}>
                            <TrashIcon className="h-4 w-4" /> Delete page
                          </button>
                        </>
                      )}
                    </Menu>
                  </div>
                </div>
                <Markdown source={page.content} projectKey={projectKey} emptyText="This page is empty. Select Edit to add content." />
              </div>
            ) : (
              <DocumentSkeleton label="Opening page" />
            )}
          </article>
        </div>
      )}
      {confirmDelete && page ? (
        <ConfirmDialog
          title={`Delete "${page.title}"?`}
          message={(tree.get(page.id) ?? []).length ? 'This page and all of its sub-pages will be permanently deleted.' : 'This page will be permanently deleted.'}
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            try {
              await workAPI.deleteWikiPage(page.id);
              setConfirmDelete(false);
              toast(`Page "${page.title}" deleted`);
              const rows = await loadPages();
              setSelectedId(rows.find((row) => row.parent_id === null)?.id ?? null);
            } catch (caught) {
              setConfirmDelete(false);
              setError(errorMessage(caught, 'Could not delete the page'));
            }
          }}
        />
      ) : null}
    </>
  );
}
