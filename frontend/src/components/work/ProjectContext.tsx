'use client';

import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AreaNode, IterationNode, Member, Person, ProjectInfo, errorMessage, workAPI } from '@/lib/work';

interface ProjectContextValue {
  projectKey: string;
  project: ProjectInfo | null;
  iterations: IterationNode[];
  areas: AreaNode[];
  members: Member[];
  /** Members as people, for identity pickers. */
  people: Person[];
  error: string | null;
  loading: boolean;
  reloadProject: () => Promise<void>;
  reloadIterations: () => Promise<void>;
  reloadAreas: () => Promise<void>;
  reloadMembers: () => Promise<void>;
  rootIteration: IterationNode | null;
  currentIteration: IterationNode | null;
}

const Context = createContext<ProjectContextValue | null>(null);

export function useProject(): ProjectContextValue {
  const value = useContext(Context);
  if (!value) throw new Error('useProject must be used inside a project route');
  return value;
}

/** Returns the context when inside a project, or null elsewhere (the shell uses this). */
export function useOptionalProject(): ProjectContextValue | null {
  return useContext(Context);
}

export function ProjectProvider({ projectKey, children }: { projectKey: string; children: ReactNode }) {
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [iterations, setIterations] = useState<IterationNode[]>([]);
  const [areas, setAreas] = useState<AreaNode[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reloadProject = useCallback(async () => setProject(await workAPI.project(projectKey)), [projectKey]);
  const reloadIterations = useCallback(async () => setIterations(await workAPI.iterations(projectKey)), [projectKey]);
  const reloadAreas = useCallback(async () => setAreas(await workAPI.areas(projectKey)), [projectKey]);
  const reloadMembers = useCallback(async () => setMembers(await workAPI.members(projectKey)), [projectKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([workAPI.project(projectKey), workAPI.iterations(projectKey), workAPI.areas(projectKey), workAPI.members(projectKey)])
      .then(([info, iterationRows, areaRows, memberRows]) => {
        if (cancelled) return;
        setProject(info);
        setIterations(iterationRows);
        setAreas(areaRows);
        setMembers(memberRows);
      })
      .catch((caught) => {
        if (!cancelled) setError(errorMessage(caught, 'Could not open this project'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectKey]);

  const value = useMemo<ProjectContextValue>(
    () => ({
      projectKey,
      project,
      iterations,
      areas,
      members,
      people: members.map((member) => member.user),
      error,
      loading,
      reloadProject,
      reloadIterations,
      reloadAreas,
      reloadMembers,
      rootIteration: iterations.find((iteration) => iteration.parent_id === null) ?? null,
      currentIteration: iterations.find((iteration) => iteration.is_current) ?? null,
    }),
    [projectKey, project, iterations, areas, members, error, loading, reloadProject, reloadIterations, reloadAreas, reloadMembers],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}
