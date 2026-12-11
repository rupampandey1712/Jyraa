'use client';

import { PageSkeleton } from '@/components/work/Skeletons';
import { ReactNode, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import {
  ChartBarSquareIcon,
  ChevronDoubleLeftIcon,
  ChevronDoubleRightIcon,
  Cog6ToothIcon,
  HomeIcon,
  ViewColumnsIcon,
} from '@heroicons/react/24/outline';
import { projectAPI } from '@/lib/api';
import { avatarColor } from '@/lib/work';
import { ProjectProvider, useProject } from '@/components/work/ProjectContext';
import { EmptyState } from '@/components/work/ui';

const RAIL_STORAGE_KEY = 'zyraa.projectRail.collapsed';

interface Hub {
  id: string;
  label: string;
  icon: typeof HomeIcon;
  children?: { segment: string; label: string }[];
}

const HUBS: Hub[] = [
  {
    id: 'overview',
    label: 'Overview',
    icon: HomeIcon,
    children: [
      { segment: '', label: 'Summary' },
      { segment: 'dashboards', label: 'Dashboards' },
      { segment: 'wiki', label: 'Wiki' },
    ],
  },
  {
    id: 'boards',
    label: 'Boards',
    icon: ViewColumnsIcon,
    children: [
      { segment: 'workitems', label: 'Work items' },
      { segment: 'boards', label: 'Boards' },
      { segment: 'backlogs', label: 'Backlogs' },
      { segment: 'sprints', label: 'Sprints' },
      { segment: 'queries', label: 'Queries' },
    ],
  },
  { id: 'analytics', label: 'Analytics', icon: ChartBarSquareIcon, children: [{ segment: 'analytics', label: 'Analytics' }] },
];

function hubFor(segment: string): string {
  return HUBS.find((hub) => hub.children?.some((child) => child.segment === segment))?.id ?? (segment === 'settings' ? 'settings' : 'overview');
}

function ProjectRail({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const pathname = usePathname() || '';
  const { projectKey, project } = useProject();
  const segment = pathname.split('/')[3] ?? '';
  const activeHub = hubFor(segment);
  const base = `/projects/${projectKey}`;
  const href = (child: string) => (child ? `${base}/${child}` : base);

  return (
    <aside
      className="project-rail fixed bottom-0 left-0 top-[var(--header-height)] z-20 hidden flex-col md:flex"
      data-collapsed={collapsed}
    >
      <Link href={base} className="flex items-center gap-2.5 px-2.5 py-3" title={project?.name}>
        <span className="project-tile" style={{ background: avatarColor(projectKey) }}>
          {(project?.name || projectKey).charAt(0).toUpperCase()}
        </span>
        {!collapsed ? (
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-semibold leading-5">{project?.name ?? projectKey}</span>
            <span className="block truncate text-[11px] text-[color:var(--text-secondary)]">{projectKey}</span>
          </span>
        ) : null}
      </Link>

      <nav className="flex-1 overflow-y-auto pb-2" aria-label="Project">
        {HUBS.map((hub) => {
          const Icon = hub.icon;
          const selected = hub.id === activeHub;
          const single = hub.children?.length === 1;
          const target = href(hub.children?.[0]?.segment ?? '');
          return (
            <div key={hub.id}>
              <Link
                href={target}
                className="hub-item"
                data-selected={selected && (single || collapsed)}
                title={collapsed ? hub.label : undefined}
              >
                <Icon className="h-[18px] w-[18px] shrink-0 text-[color:var(--text-secondary)]" />
                {!collapsed ? <span className="truncate">{hub.label}</span> : null}
              </Link>
              {!collapsed && selected && !single
                ? hub.children!.map((child) => (
                    <Link
                      key={child.segment}
                      href={href(child.segment)}
                      className="hub-item"
                      data-child="true"
                      data-selected={segment === child.segment}
                    >
                      <span className="truncate">{child.label}</span>
                    </Link>
                  ))
                : null}
            </div>
          );
        })}
      </nav>

      <Link
        href={`${base}/settings`}
        className="hub-item shrink-0 border-t border-[color:var(--line)]"
        data-selected={segment === 'settings'}
        title={collapsed ? 'Project settings' : undefined}
      >
        <Cog6ToothIcon className="h-[18px] w-[18px] shrink-0 text-[color:var(--text-secondary)]" />
        {!collapsed ? <span>Project settings</span> : null}
      </Link>
      <button type="button" onClick={onToggle} className="hub-item shrink-0" aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}>
        {collapsed ? (
          <ChevronDoubleRightIcon className="h-[18px] w-[18px] text-[color:var(--text-secondary)]" />
        ) : (
          <>
            <ChevronDoubleLeftIcon className="h-[18px] w-[18px] text-[color:var(--text-secondary)]" />
            <span className="text-[13px] text-[color:var(--text-secondary)]">Collapse</span>
          </>
        )}
      </button>
    </aside>
  );
}

/** The hub switcher for viewports too narrow for the rail. */
function MobileNav() {
  const pathname = usePathname() || '';
  const { projectKey } = useProject();
  const segment = pathname.split('/')[3] ?? '';
  const links = [
    { segment: '', label: 'Summary' },
    { segment: 'workitems', label: 'Work items' },
    { segment: 'boards', label: 'Boards' },
    { segment: 'backlogs', label: 'Backlogs' },
    { segment: 'sprints', label: 'Sprints' },
    { segment: 'queries', label: 'Queries' },
    { segment: 'wiki', label: 'Wiki' },
    { segment: 'settings', label: 'Settings' },
  ];
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-[color:var(--line)] bg-[color:var(--nav-bg)] px-2 py-1 md:hidden">
      {links.map((link) => (
        <Link
          key={link.segment}
          href={link.segment ? `/projects/${projectKey}/${link.segment}` : `/projects/${projectKey}`}
          className="shrink-0 rounded-sm px-2.5 py-1.5 text-[13px]"
          style={
            segment === link.segment
              ? { background: 'var(--surface)', fontWeight: 600, boxShadow: 'inset 0 -2px 0 var(--accent)' }
              : { color: 'var(--text-secondary)' }
          }
        >
          {link.label}
        </Link>
      ))}
    </div>
  );
}

function ProjectShell({ children }: { children: ReactNode }) {
  const { error, loading, project } = useProject();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(RAIL_STORAGE_KEY) === '1');
    } catch {
      // The default expanded rail is fine without storage.
    }
  }, []);

  const toggle = () =>
    setCollapsed((previous) => {
      const next = !previous;
      try {
        window.localStorage.setItem(RAIL_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Preference just won't persist.
      }
      return next;
    });

  return (
    <>
      <ProjectRail collapsed={collapsed} onToggle={toggle} />
      <div data-rail={collapsed ? 'collapsed' : 'expanded'}>
        <MobileNav />
        <main className="min-h-[calc(100vh-var(--header-height))] bg-[color:var(--surface)]">
          {loading && !project ? (
            <PageSkeleton />
          ) : error ? (
            <EmptyState
              title="This project can't be opened"
              action={
                <Link href="/" className="button-primary inline-flex h-8 items-center px-4 text-[13px]">
                  Back to projects
                </Link>
              }
            >
              {error}. It may not exist, or you may not be a member yet — ask a project administrator to add you.
            </EmptyState>
          ) : (
            children
          )}
        </main>
      </div>
    </>
  );
}

export default function ProjectLayout({ children }: { children: ReactNode }) {
  const params = useParams<{ key: string }>();
  const router = useRouter();
  const pathname = usePathname() || '';
  const raw = decodeURIComponent(params?.key ?? '');

  // Older links used the numeric project id; translate them to the key.
  useEffect(() => {
    if (!/^\d+$/.test(raw)) return;
    projectAPI
      .getById(Number(raw))
      .then((response) => {
        const rest = pathname.split('/').slice(3).join('/');
        router.replace(`/projects/${response.data.project_key}${rest ? `/${rest}` : ''}`);
      })
      .catch(() => router.replace('/'));
  }, [raw, pathname, router]);

  if (/^\d+$/.test(raw)) {
    return (
      <PageSkeleton />
    );
  }

  return (
    <ProjectProvider projectKey={raw}>
      <ProjectShell>{children}</ProjectShell>
    </ProjectProvider>
  );
}
