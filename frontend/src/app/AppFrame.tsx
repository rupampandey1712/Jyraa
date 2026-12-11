'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  ArrowRightOnRectangleIcon,
  CheckIcon,
  ComputerDesktopIcon,
  CpuChipIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  Squares2X2Icon,
  SunIcon,
} from '@heroicons/react/24/outline';
import { ThemePreference, getThemePreference, setThemePreference, watchSystemTheme } from '@/lib/theme';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { BrandMark } from '@/components/BrandMark';
import { Avatar, Menu } from '@/components/work/ui';

const publicRoutes = new Set(['/login', '/register']);

/** The project key in the URL, when the route is inside a project. */
export function projectKeyFromPath(pathname: string): string | null {
  const match = /^\/projects\/([^/]+)/.exec(pathname);
  if (!match || match[1] === 'new') return null;
  return decodeURIComponent(match[1]);
}

const HUB_LABELS: Record<string, string> = {
  '': 'Summary',
  wiki: 'Wiki',
  dashboards: 'Dashboards',
  workitems: 'Work items',
  boards: 'Boards',
  backlogs: 'Backlogs',
  sprints: 'Sprints',
  queries: 'Queries',
  analytics: 'Analytics',
  settings: 'Project settings',
};

function Breadcrumb({ pathname }: { pathname: string }) {
  const key = projectKeyFromPath(pathname);
  const crumbs: { label: string; href?: string }[] = [];
  if (key) {
    const hub = pathname.split('/')[3] ?? '';
    crumbs.push({ label: key, href: `/projects/${key}` });
    crumbs.push({ label: HUB_LABELS[hub] ?? hub, href: `/projects/${key}/${hub}` });
  } else if (pathname.startsWith('/projects/new')) {
    crumbs.push({ label: 'New project' });
  } else if (pathname.startsWith('/agents')) {
    crumbs.push({ label: 'AI agents' });
  } else if (pathname.startsWith('/admin')) {
    crumbs.push({ label: 'Organization settings' });
  } else if (pathname.startsWith('/dashboards')) {
    crumbs.push({ label: 'Dashboards' });
  } else if (pathname.startsWith('/analytics')) {
    crumbs.push({ label: 'Analytics' });
  }
  return (
    <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1.5 text-[13px] md:flex">
      {crumbs.map((crumb, index) => (
        <span key={index} className="flex min-w-0 items-center gap-1.5">
          <span className="text-[color:var(--text-disabled)]">/</span>
          {crumb.href && index < crumbs.length - 1 ? (
            <Link href={crumb.href} className="truncate text-[color:var(--text-secondary)] hover:text-[color:var(--text-primary)] hover:underline">
              {crumb.label}
            </Link>
          ) : (
            <span className="truncate font-semibold">{crumb.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

/** Search box: a number or KEY-123 opens that work item, other text searches the project. */
function SearchBox({ pathname }: { pathname: string }) {
  const router = useRouter();
  const [term, setTerm] = useState('');
  const key = projectKeyFromPath(pathname);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = term.trim();
    if (!value) return;
    const keyMatch = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(value);
    if (/^\d+$/.test(value) && key) {
      router.push(`/projects/${key}/workitems/${value}`);
    } else if (keyMatch) {
      router.push(`/projects/${keyMatch[1].toUpperCase()}/workitems?q=${encodeURIComponent(value)}`);
    } else if (key) {
      router.push(`/projects/${key}/workitems?q=${encodeURIComponent(value)}`);
    } else {
      router.push(`/?q=${encodeURIComponent(value)}`);
    }
    setTerm('');
  };

  return (
    <form onSubmit={submit} className="relative hidden sm:block" role="search">
      <label className="sr-only" htmlFor="global-search">
        Search
      </label>
      <MagnifyingGlassIcon className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--text-secondary)]" />
      <input
        id="global-search"
        type="search"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        placeholder={key ? 'Search work items or enter an ID' : 'Search projects'}
        className="h-8 w-48 pl-8 pr-2 text-[13px] lg:w-72"
      />
    </form>
  );
}

const THEME_OPTIONS: { value: ThemePreference; label: string; Icon: typeof SunIcon }[] = [
  { value: 'light', label: 'Light', Icon: SunIcon },
  { value: 'dark', label: 'Dark', Icon: MoonIcon },
  { value: 'system', label: 'Use device setting', Icon: ComputerDesktopIcon },
];

function TopBar({ pathname }: { pathname: string }) {
  const [theme, setTheme] = useState<ThemePreference>('system');
  useEffect(() => {
    setTheme(getThemePreference());
    return watchSystemTheme();
  }, []);
  const { user, logout, logoutEverywhere } = useAuth();
  const router = useRouter();
  const name = user?.display_name || user?.username || 'Signed in';

  return (
    <header className="ado-header sticky top-0 z-40 flex items-center gap-3 px-3">
      <Link href="/" className="flex shrink-0 items-center gap-2 pr-1" title="Organization home">
        <BrandMark compact showWordmark={false} />
        <span className="text-[15px] font-semibold text-[color:var(--text-primary)]">ZYRAA</span>
      </Link>
      <Breadcrumb pathname={pathname} />

      <div className="ml-auto flex items-center gap-1">
        <SearchBox pathname={pathname} />
        <Link href="/agents" className="command-button h-8 w-8 justify-center px-0" title="AI agents" aria-label="AI agents">
          <CpuChipIcon className="h-5 w-5 text-[color:var(--text-secondary)]" />
        </Link>
        <Link href="/" className="command-button h-8 w-8 justify-center px-0" title="All projects" aria-label="All projects">
          <Squares2X2Icon className="h-5 w-5 text-[color:var(--text-secondary)]" />
        </Link>
        <Menu
          align="right"
          width={240}
          trigger={(toggle) => (
            <button type="button" onClick={toggle} className="ml-1 rounded-full" aria-label="Account" title={name}>
              <Avatar person={user ? { display_name: name, username: user.username } : null} size={28} />
            </button>
          )}
        >
          {(close) => (
            <>
              <div className="border-b border-[color:var(--line)] px-3 pb-2 pt-1">
                <div className="truncate text-[14px] font-semibold">{name}</div>
                {user?.email ? <div className="truncate text-[12px] text-[color:var(--text-secondary)]">{user.email}</div> : null}
              </div>
              {user?.is_admin ? (
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    router.push('/admin');
                  }}
                >
                  Organization settings
                </button>
              ) : null}
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  close();
                  router.push('/security');
                }}
              >
                Security
              </button>
              <div className="menu-divider" />
              <div className="px-3 pb-1 pt-1.5 text-[12px] font-semibold text-[color:var(--text-secondary)]">Theme</div>
              {THEME_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="menuitemradio"
                  aria-checked={theme === option.value}
                  className="menu-item"
                  onClick={() => {
                    setTheme(option.value);
                    setThemePreference(option.value);
                  }}
                >
                  <option.Icon className="h-4 w-4" />
                  <span className="flex-1">{option.label}</span>
                  {theme === option.value ? <CheckIcon className="h-4 w-4 text-[color:var(--accent)]" /> : null}
                </button>
              ))}
              <div className="menu-divider" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  close();
                  void logout().then(() => router.push('/login'));
                }}
              >
                <ArrowRightOnRectangleIcon className="h-4 w-4" />
                Sign out
              </button>
              <button
                type="button"
                className="menu-item"
                title="Ends your sessions on every browser and device"
                onClick={() => {
                  close();
                  void logoutEverywhere().then(() => router.push('/login'));
                }}
              >
                Sign out everywhere
              </button>
            </>
          )}
        </Menu>
      </div>
    </header>
  );
}

function ShellLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || '/';
  const { token, isLoading } = useAuth();
  const isPublic = publicRoutes.has(pathname);

  // Signed out on a private page: go to sign-in now, rather than drawing the
  // page and waiting for its first API call to fail. (The API is what actually
  // protects the data; this keeps the screen honest.)
  useEffect(() => {
    if (!isPublic && !isLoading && !token) {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      window.location.replace(`/login?next=${next}`);
    }
  }, [isPublic, isLoading, token]);

  if (isPublic) return <>{children}</>;

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-[13px] text-[color:var(--text-secondary)]">
        Loading your workspace…
      </div>
    );
  }

  if (!token) {
    return (
      <div className="flex min-h-screen items-center justify-center text-[13px] text-[color:var(--text-secondary)]">
        Redirecting to sign in…
      </div>
    );
  }

  const inProject = projectKeyFromPath(pathname) !== null;

  return (
    <div className="min-h-screen">
      <TopBar pathname={pathname} />
      {inProject ? children : <main className="min-h-[calc(100vh-var(--header-height))] bg-[color:var(--surface)]">{children}</main>}
    </div>
  );
}

export function AppFrame({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <ShellLayout>{children}</ShellLayout>
    </AuthProvider>
  );
}
