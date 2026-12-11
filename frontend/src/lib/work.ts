import api, { API_BASE_URL } from '@/lib/api';

/* -------------------------------------------------------------------------
 * Process: the Agile process as Azure DevOps presents it.
 * ---------------------------------------------------------------------- */

export type WorkItemType = 'Epic' | 'Feature' | 'User Story' | 'Bug' | 'Task';
export type WorkItemState = 'New' | 'Active' | 'Resolved' | 'Closed' | 'Removed';

export const WORK_ITEM_TYPES: WorkItemType[] = ['Epic', 'Feature', 'User Story', 'Bug', 'Task'];

export const STATES_BY_TYPE: Record<WorkItemType, WorkItemState[]> = {
  Epic: ['New', 'Active', 'Resolved', 'Closed', 'Removed'],
  Feature: ['New', 'Active', 'Resolved', 'Closed', 'Removed'],
  'User Story': ['New', 'Active', 'Resolved', 'Closed', 'Removed'],
  Bug: ['New', 'Active', 'Resolved', 'Closed'],
  Task: ['New', 'Active', 'Closed', 'Removed'],
};

export const ALLOWED_PARENTS: Record<WorkItemType, WorkItemType[]> = {
  Epic: [],
  Feature: ['Epic'],
  'User Story': ['Feature', 'Epic'],
  Bug: ['Feature', 'Epic'],
  Task: ['User Story', 'Bug'],
};

/** The type a "+" on a row creates, one level down. */
export const CHILD_TYPE: Partial<Record<WorkItemType, WorkItemType>> = {
  Epic: 'Feature',
  Feature: 'User Story',
  'User Story': 'Task',
  Bug: 'Task',
};

/** ADO's own work item type colours. */
export const TYPE_COLOR: Record<WorkItemType, string> = {
  Epic: '#ff7b00',
  Feature: '#773b93',
  'User Story': '#009ccc',
  Bug: '#cc293d',
  Task: '#f2cb1d',
};

export const STATE_COLOR: Record<WorkItemState, string> = {
  New: '#b2b2b2',
  Active: '#007acc',
  Resolved: '#ff9d00',
  Closed: '#339933',
  Removed: '#ffffff',
};

export type BacklogLevel = 'epics' | 'features' | 'stories';

export const BACKLOG_LEVELS: { id: BacklogLevel; label: string; types: WorkItemType[]; addType: WorkItemType }[] = [
  { id: 'epics', label: 'Epics', types: ['Epic'], addType: 'Epic' },
  { id: 'features', label: 'Features', types: ['Feature'], addType: 'Feature' },
  { id: 'stories', label: 'Stories', types: ['User Story', 'Bug'], addType: 'User Story' },
];

export const ACTIVITIES = ['Deployment', 'Design', 'Development', 'Documentation', 'Requirements', 'Testing'];
export const VALUE_AREAS = ['Business', 'Architectural'];
export const RISKS = ['1 - High', '2 - Medium', '3 - Low'];
export const SEVERITIES = ['1 - Critical', '2 - High', '3 - Medium', '4 - Low'];
export const PRIORITIES = [1, 2, 3, 4];

export function isDone(state: WorkItemState): boolean {
  return state === 'Closed' || state === 'Removed';
}

/* -------------------------------------------------------------------------
 * Shapes returned by /work.
 * ---------------------------------------------------------------------- */

export interface Person {
  user_id: number;
  username: string;
  display_name: string;
}

export interface WorkItem {
  id: number;
  rev: number;
  key: string;
  project_key: string;
  type: WorkItemType;
  title: string;
  description: string | null;
  state: WorkItemState;
  reason: string;
  assigned_to: Person | null;
  created_by: Person | null;
  priority: number | null;
  story_points: number | null;
  original_estimate: number | null;
  remaining_work: number | null;
  completed_work: number;
  activity: string | null;
  value_area: string | null;
  risk: string | null;
  severity: string | null;
  acceptance_criteria: string | null;
  repro_steps: string | null;
  tags: string[];
  area_id: number;
  area_path: string;
  iteration_id: number;
  iteration_path: string;
  parent_id: number | null;
  child_count: number;
  comment_count: number;
  stack_rank: number;
  start_date: string | null;
  target_date: string | null;
  due_date: string | null;
  created_at: string;
  changed_at: string;
  closed_at: string | null;
}

export type WorkItemPatch = Partial<{
  type: WorkItemType;
  title: string;
  description: string | null;
  state: WorkItemState;
  reason: string;
  assigned_to: string | null;
  priority: number | null;
  story_points: number | null;
  original_estimate: number | null;
  remaining_work: number | null;
  completed_work: number | null;
  activity: string | null;
  value_area: string | null;
  risk: string | null;
  severity: string | null;
  acceptance_criteria: string | null;
  repro_steps: string | null;
  tags: string[];
  area_id: number;
  iteration_id: number;
  parent_id: number | null;
  start_date: string | null;
  target_date: string | null;
  due_date: string | null;
}>;

export interface ProjectInfo {
  project_id: number;
  project_key: string;
  name: string;
  description: string | null;
  is_archived: boolean;
  lead: Person | null;
  created_at: string;
  can_admin: boolean;
  can_edit: boolean;
}

export interface OrgProject {
  project_id: number;
  project_key: string;
  name: string;
  description: string | null;
  is_archived: boolean;
  created_at: string;
  work_item_count: number;
  open_count: number;
  member_count: number;
  last_changed: string;
}

export interface IterationNode {
  id: number;
  parent_id: number | null;
  name: string;
  path: string;
  start_date: string | null;
  end_date: string | null;
  timeframe: 'past' | 'current' | 'future' | null;
  sort_order: number;
  is_current?: boolean;
}

export interface AreaNode {
  id: number;
  parent_id: number | null;
  name: string;
  path: string;
  sort_order: number;
}

export interface Member {
  user: Person;
  role: 'admin' | 'member' | 'viewer';
  is_lead: boolean;
}

export interface HistoryRevision {
  changed_at: string;
  user: Person | null;
  changes: { field: string; label: string; old_value: string | null; new_value: string | null }[];
}

export interface WorkItemLinks {
  parent: WorkItem | null;
  children: WorkItem[];
  related: { link_id: number; link_type: string; item: WorkItem }[];
}

export interface CapacityMember {
  user: Person;
  activity: string | null;
  capacity_per_day: number;
  days_off: number;
  capacity: number;
  assigned_work: number;
}

export interface Capacity {
  iteration: IterationNode;
  working_days: number;
  working_days_left: number;
  members: CapacityMember[];
  unassigned_work: number;
  total_capacity: number;
  total_work: number;
  by_activity: { activity: string; capacity: number; assigned_work: number }[];
}

export interface QueryClause {
  and_or?: 'and' | 'or';
  field: string;
  operator: string;
  value: string;
}

export interface QueryDefinition {
  clauses: QueryClause[];
  columns: string[];
  sort?: { field: string; direction: 'asc' | 'desc' };
}

export interface SavedQuery {
  id: number;
  name: string;
  folder: 'my' | 'shared';
  definition: QueryDefinition;
  owner: Person | null;
  changed_at: string;
}

export interface WikiPageSummary {
  id: number;
  parent_id: number | null;
  title: string;
  sort_order: number;
  created_by: Person | null;
  updated_by: Person | null;
  created_at: string;
  updated_at: string;
}

export interface WikiPage extends WikiPageSummary {
  content: string;
}

export interface ProjectSummary {
  total: number;
  created_last_7_days: number;
  completed_last_7_days: number;
  active: number;
  by_type: Partial<Record<WorkItemType, Partial<Record<WorkItemState, number>>>>;
  current_sprint:
    | (IterationNode & { item_count: number; completed_count: number; remaining_work: number; working_days_left: number })
    | null;
  recent: WorkItem[];
  members: Member[];
}

export interface Comment {
  comment_id: number;
  issue_id: number;
  user_id: number;
  body: string;
  username: string;
  display_name: string;
  created_at: string;
}

/* -------------------------------------------------------------------------
 * API client
 * ---------------------------------------------------------------------- */

const k = (key: string) => encodeURIComponent(key);

export const workAPI = {
  projects: () => api.get<OrgProject[]>('/work/projects').then((r) => r.data),
  project: (key: string) => api.get<ProjectInfo>(`/work/projects/${k(key)}`).then((r) => r.data),
  updateProject: (key: string, data: Partial<{ name: string; description: string | null; is_archived: boolean }>) =>
    api.patch<ProjectInfo>(`/work/projects/${k(key)}`, data).then((r) => r.data),
  summary: (key: string) => api.get<ProjectSummary>(`/work/projects/${k(key)}/summary`).then((r) => r.data),

  items: (
    key: string,
    params?: Partial<{ types: string; states: string; assigned_to: string; iteration_id: number; area_id: number; under: boolean; parent_id: number; q: string }>,
  ) => api.get<WorkItem[]>(`/work/projects/${k(key)}/items`, { params }).then((r) => r.data),
  create: (key: string, data: WorkItemPatch & { type: WorkItemType; title: string; position?: 'top' | 'bottom' }) =>
    api.post<WorkItem>(`/work/projects/${k(key)}/items`, data).then((r) => r.data),
  item: (id: number) => api.get<WorkItem>(`/work/items/${id}`).then((r) => r.data),
  update: (id: number, data: WorkItemPatch & { rev?: number }) => api.patch<WorkItem>(`/work/items/${id}`, data).then((r) => r.data),
  remove: (id: number) => api.delete(`/work/items/${id}`),
  recycleBin: (key: string) =>
    api.get<(WorkItem & { deleted_at: string; deleted_by: Person | null })[]>(`/work/projects/${k(key)}/recycle-bin`).then((r) => r.data),
  restore: (id: number) => api.post<WorkItem>(`/work/items/${id}/restore`).then((r) => r.data),
  destroy: (id: number) => api.delete(`/work/items/${id}/permanent`),
  reorder: (
    id: number,
    data: { previous_id?: number | null; next_id?: number | null; change_parent?: boolean; parent_id?: number | null; iteration_id?: number },
  ) => api.post<WorkItem>(`/work/items/${id}/reorder`, data).then((r) => r.data),
  history: (id: number) => api.get<HistoryRevision[]>(`/work/items/${id}/history`).then((r) => r.data),
  links: (id: number) => api.get<WorkItemLinks>(`/work/items/${id}/links`).then((r) => r.data),
  addLink: (id: number, target: string, link_type: string) =>
    api.post(`/work/items/${id}/links`, { target, link_type }).then((r) => r.data),
  removeLink: (id: number, linkId: number) => api.delete(`/work/items/${id}/links/${linkId}`),

  comments: (id: number) => api.get<Comment[]>(`/issues/${id}/comments`, { params: { limit: 500 } }).then((r) => r.data),
  addComment: (id: number, body: string) => api.post<Comment>(`/issues/${id}/comments`, { body }).then((r) => r.data),

  areas: (key: string) => api.get<AreaNode[]>(`/work/projects/${k(key)}/areas`).then((r) => r.data),
  createArea: (key: string, data: { name: string; parent_id?: number | null }) =>
    api.post<AreaNode[]>(`/work/projects/${k(key)}/areas`, data).then((r) => r.data),
  updateArea: (id: number, data: { name?: string; parent_id?: number }) =>
    api.patch<AreaNode[]>(`/work/areas/${id}`, data).then((r) => r.data),
  deleteArea: (id: number) => api.delete(`/work/areas/${id}`),

  iterations: (key: string) => api.get<IterationNode[]>(`/work/projects/${k(key)}/iterations`).then((r) => r.data),
  createIteration: (key: string, data: { name: string; parent_id?: number | null; start_date?: string | null; end_date?: string | null }) =>
    api.post<IterationNode[]>(`/work/projects/${k(key)}/iterations`, data).then((r) => r.data),
  updateIteration: (id: number, data: { name?: string; parent_id?: number; start_date?: string | null; end_date?: string | null }) =>
    api.patch<IterationNode[]>(`/work/iterations/${id}`, data).then((r) => r.data),
  deleteIteration: (id: number) => api.delete(`/work/iterations/${id}`),

  capacity: (iterationId: number) => api.get<Capacity>(`/work/iterations/${iterationId}/capacity`).then((r) => r.data),
  setCapacity: (iterationId: number, members: { user_id: number; activity: string | null; capacity_per_day: number; days_off: number }[]) =>
    api.put<Capacity>(`/work/iterations/${iterationId}/capacity`, { members }).then((r) => r.data),

  queries: (key: string) => api.get<SavedQuery[]>(`/work/projects/${k(key)}/queries`).then((r) => r.data),
  createQuery: (key: string, data: { name: string; folder: 'my' | 'shared'; definition: QueryDefinition }) =>
    api.post<SavedQuery>(`/work/projects/${k(key)}/queries`, data).then((r) => r.data),
  updateQuery: (id: number, data: Partial<{ name: string; folder: 'my' | 'shared'; definition: QueryDefinition }>) =>
    api.patch<SavedQuery>(`/work/queries/${id}`, data).then((r) => r.data),
  deleteQuery: (id: number) => api.delete(`/work/queries/${id}`),
  runQuery: (key: string, definition: QueryDefinition) =>
    api.post<WorkItem[]>(`/work/projects/${k(key)}/queries/run`, definition).then((r) => r.data),

  wikiPages: (key: string) => api.get<WikiPageSummary[]>(`/work/projects/${k(key)}/wiki`).then((r) => r.data),
  wikiPage: (id: number) => api.get<WikiPage>(`/work/wiki/${id}`).then((r) => r.data),
  createWikiPage: (key: string, data: { title: string; content?: string; parent_id?: number | null }) =>
    api.post<WikiPage>(`/work/projects/${k(key)}/wiki`, data).then((r) => r.data),
  updateWikiPage: (id: number, data: Partial<{ title: string; content: string; parent_id: number; move_to_root: boolean }>) =>
    api.patch<WikiPage>(`/work/wiki/${id}`, data).then((r) => r.data),
  deleteWikiPage: (id: number) => api.delete(`/work/wiki/${id}`),

  members: (key: string) => api.get<Member[]>(`/work/projects/${k(key)}/members`).then((r) => r.data),
  addMember: (key: string, username: string, role: Member['role']) =>
    api.post<Member[]>(`/work/projects/${k(key)}/members`, { username, role }).then((r) => r.data),
  updateMember: (key: string, userId: number, role: Member['role']) =>
    api.patch<Member[]>(`/work/projects/${k(key)}/members/${userId}`, { role }).then((r) => r.data),
  removeMember: (key: string, userId: number) => api.delete(`/work/projects/${k(key)}/members/${userId}`),

  searchUsers: (q: string) => api.get<Person[]>('/users/search', { params: { q, limit: 10 } }).then((r) => r.data),
};

/** A readable message from an axios failure. */
export function errorMessage(caught: unknown, fallback = 'Something went wrong'): string {
  const failure = caught as { response?: { status?: number; data?: { detail?: unknown } }; message?: string; code?: string };
  // No response at all: the API is down, unreachable, or refused this origin.
  if (failure && !failure.response && (failure.code === 'ERR_NETWORK' || failure.message === 'Network Error')) {
    return `Can't reach the ZYRAA API at ${API_BASE_URL}. Check that the backend is running and that its FRONTEND_URL includes ${
      typeof window !== 'undefined' ? window.location.origin : 'this site'
    }.`;
  }
  if (failure?.response?.status === 429) return 'Too many requests. Wait a moment and try again.';
  const detail = failure?.response?.data?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg);
  if (failure?.response?.status) return `${fallback} (HTTP ${failure.response.status})`;
  return failure?.message || fallback;
}

/* -------------------------------------------------------------------------
 * Small helpers shared by the hubs.
 * ---------------------------------------------------------------------- */

/**
 * Read a date from the API. Timestamps are stored and sent as UTC without a
 * zone suffix, so one without a zone is read as UTC (the browser would assume
 * local time). A bare date ("2026-12-07") is a calendar day, so it becomes
 * local midnight of that day, not UTC midnight, which is the previous day
 * west of Greenwich.
 */
export function parseApiDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  let date: Date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    date = new Date(`${value}T00:00:00`);
  } else {
    date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value: string | null | undefined, options?: Intl.DateTimeFormatOptions): string {
  const date = parseApiDate(value);
  if (!date) return '';
  return date.toLocaleDateString(undefined, options ?? { month: 'short', day: 'numeric', year: 'numeric' });
}

export function relativeTime(value: string | null | undefined): string {
  const date = parseApiDate(value);
  if (!date) return '';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Build a parent -> ordered children map from a flat list. */
export function childrenByParent(items: WorkItem[]): Map<number | null, WorkItem[]> {
  const ids = new Set(items.map((item) => item.id));
  const map = new Map<number | null, WorkItem[]>();
  for (const item of items) {
    const parent = item.parent_id !== null && ids.has(item.parent_id) ? item.parent_id : null;
    const list = map.get(parent) ?? [];
    list.push(item);
    map.set(parent, list);
  }
  map.forEach((list) => list.sort((a, b) => a.stack_rank - b.stack_rank || a.id - b.id));
  return map;
}

export function sprintIterations(iterations: IterationNode[]): IterationNode[] {
  return iterations
    .filter((iteration) => iteration.parent_id !== null)
    .sort((a, b) => (a.start_date ?? '9999').localeCompare(b.start_date ?? '9999') || a.sort_order - b.sort_order);
}

export function initials(name: string | null | undefined): string {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

/** A stable avatar colour per person, from ADO's persona palette. */
const AVATAR_COLORS = ['#8764b8', '#00b7c3', '#c239b3', '#ca5010', '#038387', '#0078d4', '#498205', '#986f0b', '#e3008c', '#4f6bed'];
export function avatarColor(seed: string | null | undefined): string {
  if (!seed) return '#605e5c';
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}
