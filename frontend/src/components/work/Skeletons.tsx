'use client';

import { CSSProperties } from 'react';

/**
 * Loading placeholders. Each mirrors the layout it stands in for, so the page
 * keeps its shape while data arrives instead of jumping from a spinner to
 * content. Screen readers hear one "Loading" status per placeholder, not the
 * grey blocks.
 */

export function Bone({ className = '', style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden className={`skeleton block ${className}`} style={style} />;
}

function Loading({ label, className = '', children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className={className}>
      {children}
    </div>
  );
}

/* Deterministic widths so placeholders don't reshuffle on every render. */
const WIDTHS = ['72%', '58%', '84%', '46%', '66%', '78%', '52%', '62%'];
const width = (i: number) => WIDTHS[i % WIDTHS.length];

/** A board: columns of cards. */
export function BoardSkeleton({ columns = 4, label = 'Loading board' }: { columns?: number; label?: string }) {
  const cardsPer = [3, 2, 2, 1, 1, 1];
  return (
    <Loading label={label} className="flex gap-3 overflow-hidden px-4 py-4 sm:px-6">
      {Array.from({ length: columns }, (_, column) => (
        <div key={column} className="board-column w-[272px] shrink-0 p-2">
          <div className="mb-3 flex items-center gap-2 px-1 pt-1">
            <Bone className="h-2.5 w-2.5 rounded-full" />
            <Bone className="h-3.5 w-20" />
          </div>
          <div className="space-y-2">
            {Array.from({ length: cardsPer[column] ?? 1 }, (_, card) => (
              <div key={card} className="rounded-sm border border-[color:var(--line)] bg-[color:var(--surface)] p-3">
                <Bone className="h-3.5" style={{ width: width(column + card) }} />
                <div className="mt-3 flex items-center gap-2">
                  <Bone className="h-5 w-5 rounded-full" />
                  <Bone className="h-3 w-24" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </Loading>
  );
}

/** A grid: a header row and lines of cells, as on backlogs, queries and work item lists. */
export function GridSkeleton({ rows = 8, columns = 4, label = 'Loading' }: { rows?: number; columns?: number; label?: string }) {
  const template = `minmax(0, 3fr) ${'minmax(0, 1fr) '.repeat(columns - 1)}`;
  return (
    <Loading label={label} className="w-full">
      <div className="grid gap-4 border-b border-[color:var(--line)] px-2 py-2.5" style={{ gridTemplateColumns: template }}>
        {Array.from({ length: columns }, (_, i) => (
          <Bone key={i} className="h-3" style={{ width: i === 0 ? '30%' : '60%' }} />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="grid items-center gap-4 border-b border-[color:var(--neutral-8)] px-2 py-2.5" style={{ gridTemplateColumns: template }}>
          <div className="flex items-center gap-2">
            <Bone className="h-3.5 w-3.5 shrink-0" />
            <Bone className="h-3.5" style={{ width: width(row) }} />
          </div>
          {Array.from({ length: columns - 1 }, (_, i) => (
            <Bone key={i} className="h-3" style={{ width: width(row + i + 3) }} />
          ))}
        </div>
      ))}
    </Loading>
  );
}

/** A row of summary cards, as on the project overview and home page. */
export function CardsSkeleton({ count = 3, label = 'Loading' }: { count?: number; label?: string }) {
  return (
    <Loading label={label} className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="rounded border border-[color:var(--line)] bg-[color:var(--surface)] p-4">
          <div className="flex items-center gap-3">
            <Bone className="h-9 w-9" />
            <div className="flex-1 space-y-2">
              <Bone className="h-3.5" style={{ width: width(i) }} />
              <Bone className="h-3 w-16" />
            </div>
          </div>
          <Bone className="mt-4 h-3 w-full" />
          <Bone className="mt-2 h-3" style={{ width: width(i + 2) }} />
        </div>
      ))}
    </Loading>
  );
}

/** A document: a title and paragraphs, as on the wiki and settings pages. */
export function DocumentSkeleton({ label = 'Loading', lines = 7 }: { label?: string; lines?: number }) {
  return (
    <Loading label={label} className="max-w-3xl space-y-3 py-2">
      <Bone className="h-7 w-2/5" />
      <Bone className="h-3 w-28" />
      <div className="space-y-2.5 pt-3">
        {Array.from({ length: lines }, (_, i) => (
          <Bone key={i} className="h-3.5" style={{ width: i % 4 === 3 ? '45%' : `${92 - (i % 3) * 6}%` }} />
        ))}
      </div>
    </Loading>
  );
}

/** The work item form: header, field row, then two columns. */
export function FormSkeleton({ label = 'Loading work item' }: { label?: string }) {
  return (
    <Loading label={label} className="px-6 py-5">
      <Bone className="h-3 w-28" />
      <Bone className="mt-3 h-7 w-1/2" />
      <div className="mt-6 grid grid-cols-2 gap-6 sm:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="space-y-2">
            <Bone className="h-3 w-12" />
            <Bone className="h-4 w-3/4" />
          </div>
        ))}
      </div>
      <div className="mt-8 grid gap-8 md:grid-cols-[2fr_1fr]">
        <div className="space-y-3">
          <Bone className="h-4 w-28" />
          <Bone className="h-24 w-full" />
          <Bone className="h-4 w-36" />
          <Bone className="h-16 w-full" />
        </div>
        <div className="space-y-3">
          <Bone className="h-4 w-20" />
          {Array.from({ length: 4 }, (_, i) => (
            <Bone key={i} className="h-3.5" style={{ width: width(i) }} />
          ))}
        </div>
      </div>
    </Loading>
  );
}

/** A whole project page while the project itself is opening: title row, pivots, content. */
export function PageSkeleton({ label = 'Opening project' }: { label?: string }) {
  return (
    <Loading label={label}>
      <div className="border-b border-[color:var(--line)] px-4 pb-3 pt-4 sm:px-6">
        <Bone className="h-6 w-40" />
        <div className="mt-4 flex gap-4">
          <Bone className="h-3.5 w-14" />
          <Bone className="h-3.5 w-16" />
          <Bone className="h-3.5 w-12" />
        </div>
      </div>
      <div className="px-4 py-5 sm:px-6">
        <CardsSkeleton label={label} />
      </div>
    </Loading>
  );
}
