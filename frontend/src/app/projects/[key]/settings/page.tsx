'use client';

import { toast } from '@/lib/toast';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PencilIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { AreaNode, IterationNode, Member, Person, errorMessage, formatDate, workAPI } from '@/lib/work';
import { useProject } from '@/components/work/ProjectContext';
import { HubHeader, Pivot } from '@/components/work/HubHeader';
import { ConfirmDialog, Dialog, Field, IdentityPicker, MessageBar, PersonLabel } from '@/components/work/ui';

type Tab = 'overview' | 'members' | 'areas' | 'iterations';

const ROLE_HELP: Record<Member['role'], string> = {
  admin: 'Full control, including settings and members',
  member: 'Create and edit work, plan sprints',
  viewer: 'Read only',
};

function Panel({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section className="max-w-4xl">
      <h2 className="text-[16px] font-semibold">{title}</h2>
      {description ? <p className="mb-4 mt-1 text-[13px] text-[color:var(--text-secondary)]">{description}</p> : <div className="mb-3" />}
      {children}
    </section>
  );
}

function depthOf<T extends { id: number; parent_id: number | null }>(node: T, byId: Map<number, T>): number {
  let depth = 0;
  let current = node;
  while (current.parent_id !== null && byId.has(current.parent_id) && depth < 32) {
    current = byId.get(current.parent_id)!;
    depth += 1;
  }
  return depth;
}

/** Depth-first order so children sit under their parent. */
function treeOrder<T extends { id: number; parent_id: number | null }>(nodes: T[], compare: (a: T, b: T) => number): T[] {
  const children = new Map<number | null, T[]>();
  for (const node of nodes) {
    const list = children.get(node.parent_id) ?? [];
    list.push(node);
    children.set(node.parent_id, list);
  }
  const out: T[] = [];
  const visit = (parent: number | null) => {
    for (const node of (children.get(parent) ?? []).sort(compare)) {
      out.push(node);
      visit(node.id);
    }
  };
  visit(null);
  return out;
}

/** YYYY-MM-DD in local time. toISOString() would shift the date in zones east of UTC. */
function localIso(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00`);
  date.setDate(date.getDate() + days);
  return localIso(date);
}

function nextMonday(): string {
  const date = new Date();
  const day = date.getDay();
  date.setDate(date.getDate() + (day === 1 ? 0 : (8 - day) % 7));
  return localIso(date);
}

export default function ProjectSettingsPage() {
  const { projectKey, project, members, areas, iterations, reloadProject, reloadMembers, reloadAreas, reloadIterations } = useProject();
  const [tab, setTab] = useState<Tab>('overview');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('tab') as Tab | null;
    if (requested && ['overview', 'members', 'areas', 'iterations'].includes(requested)) setTab(requested);
  }, []);

  const choose = (next: Tab) => {
    setTab(next);
    setError(null);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.toString());
  };

  const attempt = async (action: () => Promise<unknown>, success?: string) => {
    setError(null);
    try {
      await action();
      if (success) toast(success);
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    }
  };

  /* ---------------- Overview ---------------- */
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  useEffect(() => {
    setName(project?.name ?? '');
    setDescription(project?.description ?? '');
  }, [project]);

  /* ---------------- Members ---------------- */
  const [newMember, setNewMember] = useState<Person | null>(null);
  const [newRole, setNewRole] = useState<Member['role']>('member');
  const [removeMember, setRemoveMember] = useState<Member | null>(null);

  /* ---------------- Areas & iterations ---------------- */
  const [nodeDialog, setNodeDialog] = useState<
    | { kind: 'area' | 'iteration'; mode: 'create' | 'edit'; id?: number; parent_id: number | null; name: string; start_date: string; end_date: string }
    | null
  >(null);
  const [deleteNode, setDeleteNode] = useState<{ kind: 'area' | 'iteration'; node: AreaNode | IterationNode } | null>(null);

  const areaRows = useMemo(() => {
    const byId = new Map(areas.map((area) => [area.id, area]));
    return treeOrder(areas, (a, b) => a.name.localeCompare(b.name)).map((area) => ({ node: area, depth: depthOf(area, byId) }));
  }, [areas]);
  const iterationRows = useMemo(() => {
    const byId = new Map(iterations.map((iteration) => [iteration.id, iteration]));
    return treeOrder(iterations, (a, b) => (a.start_date ?? '9999').localeCompare(b.start_date ?? '9999') || a.sort_order - b.sort_order).map((iteration) => ({
      node: iteration,
      depth: depthOf(iteration, byId),
    }));
  }, [iterations]);

  const rootIteration = iterations.find((iteration) => iteration.parent_id === null);

  const suggestSprint = () => {
    const dated = iterations.filter((iteration) => iteration.end_date).sort((a, b) => (a.end_date ?? '').localeCompare(b.end_date ?? ''));
    const last = dated[dated.length - 1];
    const start = last?.end_date ? addDays(last.end_date, new Date(`${last.end_date}T00:00:00`).getDay() === 5 ? 3 : 1) : nextMonday();
    const count = iterations.filter((iteration) => iteration.parent_id !== null).length + 1;
    setNodeDialog({ kind: 'iteration', mode: 'create', parent_id: rootIteration?.id ?? null, name: `Sprint ${count}`, start_date: start, end_date: addDays(start, 11) });
  };

  const saveNode = async () => {
    if (!nodeDialog) return;
    const { kind, mode, id, parent_id, name: nodeName, start_date, end_date } = nodeDialog;
    const ok = await attempt(async () => {
      if (kind === 'area') {
        if (mode === 'create') await workAPI.createArea(projectKey, { name: nodeName, parent_id });
        else await workAPI.updateArea(id!, { name: nodeName });
        await reloadAreas();
      } else {
        const dates = { start_date: start_date || null, end_date: end_date || null };
        if (mode === 'create') await workAPI.createIteration(projectKey, { name: nodeName, parent_id, ...dates });
        else await workAPI.updateIteration(id!, { ...(parent_id === null ? {} : { name: nodeName }), ...dates });
        await reloadIterations();
      }
    }, `${kind === 'area' ? 'Area' : 'Iteration'} "${nodeName}" ${mode === 'create' ? 'created' : 'saved'}`);
    if (ok) setNodeDialog(null);
  };

  const canAdmin = project?.can_admin ?? false;

  return (
    <>
      <HubHeader
        title="Project settings"
        pivots={(['overview', 'members', 'areas', 'iterations'] as Tab[]).map((name) => (
          <Pivot key={name} selected={tab === name} onClick={() => choose(name)}>
            {name === 'overview' ? 'Overview' : name === 'members' ? 'Members & permissions' : name === 'areas' ? 'Areas' : 'Iterations'}
          </Pivot>
        ))}
      />
      <div className="px-4 py-5 sm:px-6">
        {!canAdmin ? (
          <div className="mb-4 max-w-4xl">
            <MessageBar kind="info">You can view these settings. Only project administrators can change them.</MessageBar>
          </div>
        ) : null}
        {error ? (
          <div className="mb-4 max-w-4xl">
            <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
          </div>
        ) : null}

        {tab === 'overview' ? (
          <Panel title="Project details" description="The name shows across the portal and as the root of every area and iteration path. The key prefixes work item keys and cannot be changed.">
            <div className="max-w-xl space-y-4">
              <Field label="Project name">
                <input value={name} onChange={(event) => setName(event.target.value)} disabled={!canAdmin} className="h-8 w-full px-2 text-[13px]" />
              </Field>
              <Field label="Project key">
                <input value={projectKey} readOnly className="h-8 w-full bg-[color:var(--neutral-4)] px-2 text-[13px]" />
              </Field>
              <Field label="Description">
                <textarea value={description} onChange={(event) => setDescription(event.target.value)} disabled={!canAdmin} rows={6} className="w-full px-2 py-1.5 text-[13px]" />
              </Field>
              <Field label="Process">
                <input value="Agile — Epic › Feature › User Story / Bug › Task" readOnly className="h-8 w-full bg-[color:var(--neutral-4)] px-2 text-[13px]" />
              </Field>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="button-primary h-8 px-4 text-[13px]"
                  disabled={!canAdmin || !name.trim()}
                  onClick={() =>
                    void attempt(async () => {
                      await workAPI.updateProject(projectKey, { name: name.trim(), description: description || null });
                      await Promise.all([reloadProject(), reloadAreas(), reloadIterations()]);
                    }, 'Project details saved.')
                  }
                >
                  Save
                </button>
                <button
                  type="button"
                  className="button-secondary h-8 px-4 text-[13px]"
                  disabled={!canAdmin}
                  onClick={() =>
                    void attempt(async () => {
                      await workAPI.updateProject(projectKey, { is_archived: !project?.is_archived });
                      await reloadProject();
                    }, project?.is_archived ? 'Project restored.' : 'Project archived. It stays readable and can be restored here.')
                  }
                >
                  {project?.is_archived ? 'Restore project' : 'Archive project'}
                </button>
              </div>
              <p className="pt-2 text-[12px] text-[color:var(--text-secondary)]">
                Webhooks, issue templates, audit log and background tasks are in{' '}
                <Link href="/admin" className="link">
                  Organization settings
                </Link>
                .
              </p>
            </div>
          </Panel>
        ) : null}

        {tab === 'members' ? (
          <Panel title="Members" description="Members can see the project in their list and work in it according to their role.">
            {canAdmin ? (
              <div className="card mb-4 flex flex-wrap items-end gap-2 p-3">
                <Field label="Person" className="w-64">
                  <IdentityPicker value={newMember} onChange={setNewMember} placeholder="Search people" />
                </Field>
                <Field label="Role" className="w-40">
                  <select value={newRole} onChange={(event) => setNewRole(event.target.value as Member['role'])} className="h-8 w-full px-2 text-[13px]">
                    <option value="admin">Administrator</option>
                    <option value="member">Contributor</option>
                    <option value="viewer">Reader</option>
                  </select>
                </Field>
                <button
                  type="button"
                  className="button-primary h-8 px-4 text-[13px]"
                  disabled={!newMember}
                  onClick={() =>
                    void attempt(async () => {
                      await workAPI.addMember(projectKey, newMember!.username, newRole);
                      await reloadMembers();
                      setNewMember(null);
                    }, `${newMember?.display_name} added.`)
                  }
                >
                  Add
                </button>
                <span className="text-[12px] text-[color:var(--text-secondary)]">{ROLE_HELP[newRole]}</span>
              </div>
            ) : null}
            <table className="ado-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Username</th>
                  <th>Role</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member.user.user_id}>
                    <td>
                      <PersonLabel person={member.user} size={24} />
                    </td>
                    <td className="text-[color:var(--text-secondary)]">{member.user.username}</td>
                    <td>
                      {member.is_lead ? (
                        <span>Administrator (project lead)</span>
                      ) : (
                        <select
                          value={member.role}
                          disabled={!canAdmin}
                          onChange={(event) =>
                            void attempt(async () => {
                              await workAPI.updateMember(projectKey, member.user.user_id, event.target.value as Member['role']);
                              await reloadMembers();
                            }, 'Role updated.')
                          }
                          className="h-7 px-1 text-[13px]"
                        >
                          <option value="admin">Administrator</option>
                          <option value="member">Contributor</option>
                          <option value="viewer">Reader</option>
                        </select>
                      )}
                    </td>
                    <td className="text-right">
                      {canAdmin && !member.is_lead ? (
                        <button type="button" className="command-button h-7 w-7 justify-center px-0" aria-label={`Remove ${member.user.display_name}`} onClick={() => setRemoveMember(member)}>
                          <TrashIcon className="h-4 w-4" />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ) : null}

        {tab === 'areas' ? (
          <Panel title="Areas" description="Areas group work by team, product area or component. Work items in a deleted area move to its parent.">
            {canAdmin ? (
              <button
                type="button"
                className="command-button mb-2"
                onClick={() => setNodeDialog({ kind: 'area', mode: 'create', parent_id: areas.find((area) => area.parent_id === null)?.id ?? null, name: '', start_date: '', end_date: '' })}
              >
                <PlusIcon className="h-4 w-4" /> New area
              </button>
            ) : null}
            <table className="ado-table">
              <thead>
                <tr>
                  <th className="w-full">Area</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {areaRows.map(({ node, depth }) => (
                  <tr key={node.id}>
                    <td>
                      <span style={{ paddingLeft: depth * 20 }} className={depth === 0 ? 'font-semibold' : ''}>
                        {node.name}
                      </span>
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {canAdmin ? (
                        <>
                          <button type="button" className="command-button h-7 px-2 text-[12px]" onClick={() => setNodeDialog({ kind: 'area', mode: 'create', parent_id: node.id, name: '', start_date: '', end_date: '' })}>
                            <PlusIcon className="h-3.5 w-3.5" /> Child
                          </button>
                          {node.parent_id !== null ? (
                            <>
                              <button type="button" className="command-button h-7 w-7 justify-center px-0" aria-label={`Rename ${node.name}`} onClick={() => setNodeDialog({ kind: 'area', mode: 'edit', id: node.id, parent_id: node.parent_id, name: node.name, start_date: '', end_date: '' })}>
                                <PencilIcon className="h-4 w-4" />
                              </button>
                              <button type="button" className="command-button h-7 w-7 justify-center px-0" aria-label={`Delete ${node.name}`} onClick={() => setDeleteNode({ kind: 'area', node })}>
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            </>
                          ) : null}
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ) : null}

        {tab === 'iterations' ? (
          <Panel title="Iterations" description="Iterations with dates are sprints. Work items in a deleted iteration move to its parent — usually back to the backlog.">
            {canAdmin ? (
              <button type="button" className="command-button mb-2" onClick={suggestSprint}>
                <PlusIcon className="h-4 w-4" /> New sprint
              </button>
            ) : null}
            <table className="ado-table">
              <thead>
                <tr>
                  <th className="w-full">Iteration</th>
                  <th>Start date</th>
                  <th>End date</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {iterationRows.map(({ node, depth }) => (
                  <tr key={node.id}>
                    <td>
                      <span style={{ paddingLeft: depth * 20 }} className={depth === 0 ? 'font-semibold' : ''}>
                        {node.name}
                      </span>
                      {node.is_current ? <span className="ado-pill ml-2 h-[18px] px-1.5 text-[11px]" style={{ background: 'var(--accent-wash)', color: 'var(--accent-pressed)' }}>Current</span> : null}
                    </td>
                    <td className="whitespace-nowrap">{formatDate(node.start_date)}</td>
                    <td className="whitespace-nowrap">{formatDate(node.end_date)}</td>
                    <td className="whitespace-nowrap text-right">
                      {canAdmin && node.parent_id !== null ? (
                        <>
                          <button
                            type="button"
                            className="command-button h-7 w-7 justify-center px-0"
                            aria-label={`Edit ${node.name}`}
                            onClick={() => setNodeDialog({ kind: 'iteration', mode: 'edit', id: node.id, parent_id: node.parent_id, name: node.name, start_date: node.start_date ?? '', end_date: node.end_date ?? '' })}
                          >
                            <PencilIcon className="h-4 w-4" />
                          </button>
                          <button type="button" className="command-button h-7 w-7 justify-center px-0" aria-label={`Delete ${node.name}`} onClick={() => setDeleteNode({ kind: 'iteration', node })}>
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>
        ) : null}
      </div>

      {nodeDialog ? (
        <Dialog
          title={`${nodeDialog.mode === 'create' ? 'New' : 'Edit'} ${nodeDialog.kind === 'area' ? 'area' : 'iteration'}`}
          onClose={() => setNodeDialog(null)}
          width={460}
          footer={
            <>
              <button type="button" className="button-secondary h-8 px-4 text-[13px]" onClick={() => setNodeDialog(null)}>
                Cancel
              </button>
              <button type="button" className="button-primary h-8 px-4 text-[13px]" disabled={!nodeDialog.name.trim()} onClick={() => void saveNode()}>
                Save
              </button>
            </>
          }
        >
          <div className="space-y-3">
            {error ? <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar> : null}
            <Field label="Name">
              <input autoFocus value={nodeDialog.name} onChange={(event) => setNodeDialog({ ...nodeDialog, name: event.target.value })} className="h-8 w-full px-2 text-[13px]" />
            </Field>
            {nodeDialog.kind === 'iteration' ? (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Start date">
                  <input type="date" value={nodeDialog.start_date} onChange={(event) => setNodeDialog({ ...nodeDialog, start_date: event.target.value })} className="h-8 w-full px-2 text-[13px]" />
                </Field>
                <Field label="End date">
                  <input type="date" value={nodeDialog.end_date} onChange={(event) => setNodeDialog({ ...nodeDialog, end_date: event.target.value })} className="h-8 w-full px-2 text-[13px]" />
                </Field>
              </div>
            ) : null}
            <p className="text-[12px] text-[color:var(--text-secondary)]">
              Under: {(nodeDialog.kind === 'area' ? areas : iterations).find((node) => node.id === nodeDialog.parent_id)?.path ?? '—'}
            </p>
          </div>
        </Dialog>
      ) : null}

      {deleteNode ? (
        <ConfirmDialog
          title={`Delete "${deleteNode.node.name}"?`}
          message={`It and any child ${deleteNode.kind === 'area' ? 'areas' : 'iterations'} are removed. Their work items move to the parent.`}
          onClose={() => setDeleteNode(null)}
          onConfirm={async () => {
            await attempt(async () => {
              if (deleteNode.kind === 'area') {
                await workAPI.deleteArea(deleteNode.node.id);
                await reloadAreas();
              } else {
                await workAPI.deleteIteration(deleteNode.node.id);
                await reloadIterations();
              }
            }, `"${deleteNode.node.name}" deleted`);
            setDeleteNode(null);
          }}
        />
      ) : null}

      {removeMember ? (
        <ConfirmDialog
          title={`Remove ${removeMember.user.display_name}?`}
          message="They lose their role in this project. Work assigned to them stays assigned."
          confirmLabel="Remove"
          onClose={() => setRemoveMember(null)}
          onConfirm={async () => {
            await attempt(async () => {
              await workAPI.removeMember(projectKey, removeMember.user.user_id);
              await reloadMembers();
            }, `${removeMember.user.display_name} removed from the project`);
            setRemoveMember(null);
          }}
        />
      ) : null}
    </>
  );
}
