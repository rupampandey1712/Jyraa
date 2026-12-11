'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { analyticsAPI, projectAPI } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useOptionalProject } from '@/components/work/ProjectContext';
import { Project } from '@/types';
import {
  AgingWip,
  ControlChart as ControlChartData,
  CreatedVsResolved,
  CumulativeFlow,
  EpicProgress,
  ProjectOverview,
  Throughput,
  Velocity,
  Workload,
} from '@/types/analytics';
import { ControlChart, CreatedVsResolvedChart, CumulativeFlowChart, OpenBacklogChart, ThroughputChart } from '@/components/analytics/FlowCharts';
import { AgingWipTable, EpicProgressList, OverviewTiles, StatusBreakdown, WorkloadChart } from '@/components/analytics/Breakdowns';
import { BurndownChart, VelocityChart } from '@/components/analytics/SprintCharts';
import { Burndown } from '@/types/analytics';

/**
 * Turn a failed request into something a reader can act on. Swallowing the
 * reason makes an outage and a bad project id look identical on screen.
 */
function describeRequestFailure(caught: unknown, fallback: string): string {
  const detail = (caught as { response?: { status?: number; data?: { detail?: string } }; message?: string }) ?? {};
  const status = detail.response?.status;
  const serverDetail = detail.response?.data?.detail;
  if (serverDetail) return `${fallback} ${status ?? ''} ${serverDetail}`.trim();
  if (status) return `${fallback} (HTTP ${status})`;
  if (detail.message) return `${fallback} ${detail.message}`;
  return fallback;
}

const WINDOWS = [
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];

/** Everything the page loads for the selected project, kept in one place. */
interface ProjectAnalytics {
  overview: ProjectOverview;
  flow: CumulativeFlow;
  control: ControlChartData;
  intake: CreatedVsResolved;
  throughput: Throughput;
  aging: AgingWip;
  workload: Workload;
  epics: EpicProgress;
}

export default function AnalyticsPage() {
  const { token } = useAuth();
  const router = useRouter();
  // Inside a project route the page is scoped to that project.
  const scopedProjectId = useOptionalProject()?.project?.project_id ?? null;

  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState<number | null>(null);
  const [days, setDays] = useState(30);

  const [data, setData] = useState<ProjectAnalytics | null>(null);
  const [velocity, setVelocity] = useState<Velocity | null>(null);
  const [sprintId, setSprintId] = useState<number | null>(null);
  const [burndown, setBurndown] = useState<Burndown | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      router.push('/login');
      return;
    }
    void (async () => {
      try {
        const response = await projectAPI.getAll({ limit: 100 });
        const items = response.data as Project[];
        setProjects(items);
        setProjectId((current) => current ?? scopedProjectId ?? items[0]?.project_id ?? null);
      } catch (caught) {
        setError(describeRequestFailure(caught, 'Could not load projects.'));
        setLoading(false);
      }
    })();
  }, [token, router, scopedProjectId]);

  const loadProjectAnalytics = useCallback(async (id: number, windowDays: number) => {
    setLoading(true);
    setError(null);
    try {
      const [overview, flow, control, intake, throughput, aging, workload, epics] = await Promise.all([
        analyticsAPI.overview(id, windowDays),
        analyticsAPI.cumulativeFlow(id, windowDays),
        analyticsAPI.controlChart(id, Math.max(windowDays, 30)),
        analyticsAPI.createdVsResolved(id, windowDays),
        analyticsAPI.throughput(id, Math.max(windowDays, 28)),
        analyticsAPI.agingWip(id),
        analyticsAPI.workload(id),
        analyticsAPI.epicProgress(id),
      ]);
      setData({
        overview: overview.data,
        flow: flow.data,
        control: control.data,
        intake: intake.data,
        throughput: throughput.data,
        aging: aging.data,
        workload: workload.data,
        epics: epics.data,
      });
    } catch (caught) {
      setError(describeRequestFailure(caught, 'Could not load analytics for this project.'));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (projectId === null) return;
    void loadProjectAnalytics(projectId, days);
  }, [projectId, days, loadProjectAnalytics]);

  // Velocity and burndown follow the project's sprints: the iterations the
  // Sprints hub plans with. The velocity rows double as the sprint picker.
  useEffect(() => {
    if (projectId === null) return;
    setVelocity(null);
    setSprintId(null);
    void (async () => {
      try {
        const response = await analyticsAPI.projectVelocity(projectId);
        const result = response.data as Velocity;
        setVelocity(result);
        const rows = result.sprints;
        const current = rows.find((sprint) => sprint.status === 'active') ?? rows[rows.length - 1];
        setSprintId(current?.sprint_id ?? null);
      } catch {
        setVelocity(null);
      }
    })();
  }, [projectId]);

  const sprints = velocity?.sprints ?? [];

  useEffect(() => {
    if (sprintId === null) {
      setBurndown(null);
      return;
    }
    void (async () => {
      try {
        const response = await analyticsAPI.iterationBurndown(sprintId);
        setBurndown(response.data);
      } catch {
        setBurndown(null);
      }
    })();
  }, [sprintId]);

  const selectedProject = useMemo(
    () => projects.find((project) => project.project_id === projectId) ?? null,
    [projects, projectId],
  );

  return (
    <div className="space-y-6">
      <section>
        <p className="max-w-3xl text-[13px] leading-5 text-slate-600">
          Cycle time, cumulative flow, intake against completion, and sprint burndown — computed from recorded
          state changes rather than point-in-time snapshots.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <label className={`${scopedProjectId ? 'hidden' : 'flex'} items-center gap-2 text-xs font-medium text-slate-600`}>
            Project
            <select
              value={projectId ?? ''}
              onChange={(event) => setProjectId(Number(event.target.value))}
              className="rounded-sm border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              {projects.map((project) => (
                <option key={project.project_id} value={project.project_id}>
                  {project.project_key} · {project.name}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-center gap-1 rounded-sm border border-slate-300 bg-white p-1">
            {WINDOWS.map((option) => (
              <button
                key={option.days}
                onClick={() => setDays(option.days)}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium transition ${
                  days === option.days ? 'bg-[color:var(--accent)] text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>

          {sprints.length > 0 ? (
            <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
              Sprint
              <select
                value={sprintId ?? ''}
                onChange={(event) => setSprintId(Number(event.target.value))}
                className="rounded-sm border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {sprints.map((sprint) => (
                  <option key={sprint.sprint_id} value={sprint.sprint_id}>
                    {sprint.name}
                    {sprint.status === 'active' ? ' (current)' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </section>

      {error ? (
        <div className="rounded-sm border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-700">{error}</div>
      ) : null}

      {loading && !data ? (
        <div className="glass-panel rounded px-6 py-16 text-center text-sm text-slate-500">
          Loading analytics…
        </div>
      ) : null}

      {data ? (
        <>
          <OverviewTiles data={data.overview} />

          <div className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <CumulativeFlowChart data={data.flow} />
            </div>
            <StatusBreakdown data={data.workload} />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <ControlChart data={data.control} />
            </div>
            <AgingWipTable data={data.aging} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <CreatedVsResolvedChart data={data.intake} />
            <OpenBacklogChart data={data.intake} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <ThroughputChart data={data.throughput} />
            <WorkloadChart data={data.workload} />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            {burndown ? <BurndownChart data={burndown} /> : null}
            {velocity ? <VelocityChart data={velocity} /> : null}
          </div>

          <EpicProgressList data={data.epics} />
        </>
      ) : null}

      {!loading && !data && !error && selectedProject === null ? (
        <div className="glass-panel rounded px-6 py-16 text-center text-sm text-slate-500">
          Create a project to start seeing delivery analytics.
        </div>
      ) : null}
    </div>
  );
}
