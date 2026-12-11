'use client';

import { HubHeader } from '@/components/work/HubHeader';
import { DocumentSkeleton } from '@/components/work/Skeletons';
import { EmptyState, MessageBar } from '@/components/work/ui';
import { parseApiDate } from '@/lib/work';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { auditAPI, permissionAPI, projectAPI, taskAPI, templateAPI, userAPI, webhookAPI } from '@/lib/api';
import { AuditEvent, BackgroundTask, Permission, Project, ProjectRole, User } from '@/types';
import { useAuth } from '@/lib/auth-context';
import { toast } from '@/lib/toast';
import { errorMessage } from '@/lib/work';

export default function AdminPage() {
  const { token, user, isLoading } = useAuth();
  const isAdmin = Boolean(user?.is_admin);
  const [loadError, setLoadError] = useState<string | null>(null);
  const router = useRouter();
  const [projects, setProjects] = useState<Project[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [roles, setRoles] = useState<ProjectRole[]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [webhookUrl, setWebhookUrl] = useState('https://example.com/webhook');
  const [templateName, setTemplateName] = useState('Bug report');

  useEffect(() => {
    if (!token) {
      router.push('/login');
      return;
    }
    if (isAdmin) void loadAdminData();
  }, [token, router, isAdmin]);

  useEffect(() => {
    if (selectedProjectId) void loadProjectRoles(selectedProjectId);
  }, [selectedProjectId]);

  const loadAdminData = async () => {
    // Each section loads on its own, so one failing request doesn't blank the page.
    const results = await Promise.allSettled([
      projectAPI.getAll(),
      userAPI.search({ limit: 25 }),
      permissionAPI.getPermissions(),
      auditAPI.getAll({ limit: 25 }),
      taskAPI.getAll({ limit: 25 }),
    ]);
    const data = <T,>(index: number): T[] => {
      const result = results[index];
      return result.status === 'fulfilled' ? (result.value.data as T[]) : [];
    };
    const failed = results.filter((result) => result.status === 'rejected').length;
    setLoadError(failed ? `${failed} section${failed === 1 ? '' : 's'} could not be loaded.` : null);
    const projectItems = data<Project>(0);
    const userItems = data<User>(1);
    setProjects(projectItems);
    setUsers(userItems);
    setPermissions(data<Permission>(2));
    setAudit(data<AuditEvent>(3));
    setTasks(data<BackgroundTask>(4));
    setSelectedProjectId(projectItems[0]?.project_id || null);
    setSelectedUserId(userItems[0]?.user_id || null);
  };

  const loadProjectRoles = async (projectId: number) => {
    const response = await permissionAPI.getProjectRoles(projectId);
    setRoles(response.data as ProjectRole[]);
  };

  const grantMemberRole = async () => {
    if (!selectedProjectId || !selectedUserId) return;
    await permissionAPI.upsertProjectRole(selectedProjectId, {
      user_id: selectedUserId,
      role_type: 'member',
      permissions: ['project.read', 'issue.create', 'issue.update'],
    });
    await loadProjectRoles(selectedProjectId);
  };

  const createWebhook = async () => {
    if (!selectedProjectId) return;
    await webhookAPI.create({
      project_id: selectedProjectId,
      name: 'Issue events',
      url: webhookUrl,
      events: ['workitem.created', 'workitem.updated'],
    });
  };

  const createTemplate = async () => {
    if (!selectedProjectId) return;
    await templateAPI.create({
      project_id: selectedProjectId,
      name: templateName,
      issue_type_id: 4,
      summary_template: '[Bug] ',
      description_template: 'Steps to reproduce:\n\nExpected:\n\nActual:\n',
    });
  };

  const processTasks = async () => {
    await taskAPI.process();
    const response = await taskAPI.getAll({ limit: 25 });
    setTasks(response.data as BackgroundTask[]);
  };

  if (isLoading || (token && !user)) {
    return (
      <>
        <HubHeader title="Organization settings" />
        <div className="px-4 py-6 sm:px-6">
          <DocumentSkeleton label="Loading organization settings" lines={4} />
        </div>
      </>
    );
  }

  if (!isAdmin) {
    return (
      <>
        <HubHeader title="Organization settings" />
        <EmptyState title="Organization settings are for administrators">
          Ask an organization administrator to change permissions, webhooks, templates or background processing. Settings for a
          single project are under that project&apos;s Project settings.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <HubHeader title="Organization settings" />
      <div className="space-y-6 px-4 py-4 sm:px-6">
        {loadError ? <MessageBar onDismiss={() => setLoadError(null)}>{loadError}</MessageBar> : null}
        <AddUserPanel onAdded={() => void loadAdminData()} />

        <section>
        <p className="max-w-3xl text-[13px] leading-5 text-slate-600">
          Manage ACLs, webhooks, issue templates, audit events, email queue tasks, and background processing.
        </p>
      </section>

      <section className="glass-panel rounded p-6">
        <div className="flex flex-wrap gap-3">
          <select value={selectedProjectId || ''} onChange={(event) => setSelectedProjectId(Number(event.target.value))} className="rounded-sm border border-slate-300 bg-white px-4 py-2.5 text-sm">
            {projects.map((project) => <option key={project.project_id} value={project.project_id}>{project.project_key} - {project.name}</option>)}
          </select>
          <select value={selectedUserId || ''} onChange={(event) => setSelectedUserId(Number(event.target.value))} className="rounded-sm border border-slate-300 bg-white px-4 py-2.5 text-sm">
            {users.map((user) => <option key={user.user_id} value={user.user_id}>{user.display_name} (@{user.username})</option>)}
          </select>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <div className="glass-panel rounded p-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="eyebrow">Advanced ACLs</p>
              <h3 className="mt-2 text-xl font-semibold text-slate-950">Project roles</h3>
            </div>
            <button onClick={() => void grantMemberRole()} className="button-primary rounded-sm px-4 py-2 text-sm font-semibold text-white">Grant member</button>
          </div>
          <div className="mt-5 space-y-3">
            {roles.map((role) => (
              <div key={role.role_id} className="soft-panel rounded-sm p-4">
                <p className="text-sm font-semibold text-slate-950">{role.display_name || role.username}</p>
                <p className="mt-1 text-xs text-slate-500">{role.role_type} | {role.permissions.join(', ') || 'No explicit permissions'}</p>
              </div>
            ))}
          </div>
          <div className="mt-5 rounded-sm bg-slate-50 p-4">
            <p className="text-xs font-semibold text-slate-500">Available permissions</p>
            <p className="mt-2 text-xs leading-6 text-slate-600">{permissions.map((permission) => permission.permission_key).join(', ')}</p>
          </div>
        </div>

        <div className="glass-panel rounded p-6">
          <p className="eyebrow">Webhooks and templates</p>
          <h3 className="mt-2 text-xl font-semibold text-slate-950">Integration setup</h3>
          <div className="mt-5 space-y-4">
            <div>
              <label className="text-sm font-semibold text-slate-700">Webhook URL</label>
              <input value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} className="mt-2 w-full rounded-sm border border-slate-300 px-4 py-2.5 text-sm" />
              <button onClick={() => void createWebhook()} className="button-secondary mt-3 rounded-sm px-4 py-2 text-sm font-semibold">Create webhook</button>
            </div>
            <div>
              <label className="text-sm font-semibold text-slate-700">Template name</label>
              <input value={templateName} onChange={(event) => setTemplateName(event.target.value)} className="mt-2 w-full rounded-sm border border-slate-300 px-4 py-2.5 text-sm" />
              <button onClick={() => void createTemplate()} className="button-secondary mt-3 rounded-sm px-4 py-2 text-sm font-semibold">Create bug template</button>
            </div>
          </div>
        </div>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <div className="glass-panel rounded p-6">
          <div className="flex items-center justify-between">
            <div>
              <p className="eyebrow">Background tasks</p>
              <h3 className="mt-2 text-xl font-semibold text-slate-950">Email and notification queue</h3>
            </div>
            <button onClick={() => void processTasks()} className="button-primary rounded-sm px-4 py-2 text-sm font-semibold text-white">Process</button>
          </div>
          <div className="mt-5 space-y-3">
            {tasks.map((task) => (
              <div key={task.task_id} className="soft-panel rounded-sm p-4">
                <p className="text-sm font-semibold text-slate-950">#{task.task_id} {task.task_type}</p>
                <p className="mt-1 text-xs text-slate-500">{task.status} | {task.error_message || 'No error'}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="glass-panel rounded p-6">
          <p className="eyebrow">Audit log</p>
          <h3 className="mt-2 text-xl font-semibold text-slate-950">Recent changes</h3>
          <div className="mt-5 space-y-3">
            {audit.map((event) => (
              <div key={event.audit_id} className="soft-panel rounded-sm p-4">
                <p className="text-sm font-semibold text-slate-950">{event.action_type} {event.entity_type}</p>
                <p className="mt-1 text-xs text-slate-500">Entity #{event.entity_id || 'n/a'} | {event.username || 'System'} | {parseApiDate(event.created_at)?.toLocaleString() ?? ''}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
    </>
  );
}

const EMPTY_USER = { username: '', display_name: '', email: '', password: '' };
const FIELD = 'h-8 w-full rounded-sm border border-[color:var(--line-strong)] bg-[color:var(--surface)] px-2 text-[13px]';

/**
 * Self-registration is off by default, so this is how people join: an
 * administrator adds them with a first password and shares it privately.
 */
function AddUserPanel({ onAdded }: { onAdded: () => void }) {
  const [draft, setDraft] = useState(EMPTY_USER);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof EMPTY_USER) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const ready = Object.values(draft).every((value) => value.trim());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await userAPI.create({ ...draft, username: draft.username.trim(), email: draft.email.trim(), display_name: draft.display_name.trim() });
      toast(`${draft.display_name.trim()} added. Share the first password with them privately.`);
      setDraft(EMPTY_USER);
      onAdded();
    } catch (caught) {
      setError(errorMessage(caught, 'Could not add the user'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="glass-panel rounded p-6">
      <h2 className="text-[16px] font-semibold">Add user</h2>
      <p className="mt-1 text-[13px] text-[color:var(--text-secondary)]">
        Sign-up is turned off, so people join when an administrator adds them. New users see nothing until a project adds them.
      </p>
      {error ? (
        <div className="mt-3">
          <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar>
        </div>
      ) : null}
      <form className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={submit}>
        <label className="text-[12px] font-semibold">
          Username
          <input className={`${FIELD} mt-1`} value={draft.username} onChange={set('username')} autoComplete="off" />
        </label>
        <label className="text-[12px] font-semibold">
          Display name
          <input className={`${FIELD} mt-1`} value={draft.display_name} onChange={set('display_name')} autoComplete="off" />
        </label>
        <label className="text-[12px] font-semibold">
          Email
          <input className={`${FIELD} mt-1`} type="email" value={draft.email} onChange={set('email')} autoComplete="off" />
        </label>
        <label className="text-[12px] font-semibold">
          First password
          <input className={`${FIELD} mt-1`} type="password" value={draft.password} onChange={set('password')} autoComplete="new-password" />
        </label>
        <div className="sm:col-span-2 lg:col-span-4">
          <button type="submit" className="button-primary h-8 px-4 text-[13px]" disabled={!ready || saving}>
            {saving ? 'Adding…' : 'Add user'}
          </button>
        </div>
      </form>
    </section>
  );
}
