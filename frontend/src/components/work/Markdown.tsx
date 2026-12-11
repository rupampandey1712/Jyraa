'use client';

import Link from 'next/link';
import { Fragment, ReactNode, useState } from 'react';

/**
 * A small markdown renderer that builds React elements rather than HTML, so text
 * pasted into a wiki page or description can never inject markup or script.
 *
 * Supports headings, paragraphs, bold/italic/strike, inline and fenced code,
 * links, bullet/numbered/task lists (nested by indentation), block quotes,
 * horizontal rules, pipe tables, and `#123` work item mentions.
 */

function safeHref(url: string): string | null {
  const trimmed = url.trim();
  if (/^(https?:|mailto:)/i.test(trimmed) || trimmed.startsWith('#')) return trimmed;
  // A path on this site. Not "//host" or "/\\host": browsers read those as another site.
  if (/^\/(?![\/\\])/.test(trimmed)) return trimmed;
  return null;
}

function inline(text: string, projectKey: string | undefined, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Order matters: code first so its contents are not formatted.
  const pattern =
    /(`[^`]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(~~([^~]+)~~)|(\*([^*\s][^*]*)\*)|(_([^_\s][^_]*)_)|(https?:\/\/[^\s<]+[^\s<.,;:!?)])|((^|\s)#(\d+)\b)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const key = `${keyPrefix}-${index++}`;
    if (match[1]) {
      nodes.push(<code key={key} className="md-code">{match[1].slice(1, -1)}</code>);
    } else if (match[2]) {
      const href = safeHref(match[4]);
      nodes.push(
        href ? (
          <a key={key} href={href} className="link" target={href.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer">
            {inline(match[3], projectKey, key)}
          </a>
        ) : (
          match[3]
        ),
      );
    } else if (match[5] || match[7]) {
      nodes.push(<strong key={key}>{inline(match[6] ?? match[8], projectKey, key)}</strong>);
    } else if (match[9]) {
      nodes.push(<del key={key}>{inline(match[10], projectKey, key)}</del>);
    } else if (match[11] || match[13]) {
      nodes.push(<em key={key}>{inline(match[12] ?? match[14], projectKey, key)}</em>);
    } else if (match[15]) {
      nodes.push(
        <a key={key} href={match[15]} className="link" target="_blank" rel="noopener noreferrer">
          {match[15]}
        </a>,
      );
    } else if (match[16]) {
      const id = match[18];
      if (match[17]) nodes.push(match[17]);
      nodes.push(
        projectKey ? (
          <Link key={key} href={`/projects/${projectKey}/workitems/${id}`} className="link">
            #{id}
          </Link>
        ) : (
          `#${id}`
        ),
      );
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

interface ListItem {
  indent: number;
  ordered: boolean;
  task: boolean | null;
  text: string;
}

function renderList(items: ListItem[], projectKey: string | undefined, key: string): ReactNode {
  // Group consecutive items into a tree by indentation.
  type Node = ListItem & { children: Node[] };
  const root: Node[] = [];
  const stack: Node[] = [];
  for (const item of items) {
    const node: Node = { ...item, children: [] };
    while (stack.length && stack[stack.length - 1].indent >= item.indent) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else root.push(node);
    stack.push(node);
  }
  const draw = (nodes: Node[], depth: number): ReactNode => {
    const ordered = nodes[0]?.ordered;
    const Tag = ordered ? 'ol' : 'ul';
    return (
      <Tag key={`${key}-${depth}`} className={ordered ? 'md-ol' : nodes.every((n) => n.task !== null) ? 'md-tasks' : 'md-ul'}>
        {nodes.map((node, i) => (
          <li key={`${key}-${depth}-${i}`}>
            {node.task !== null ? (
              <input type="checkbox" checked={node.task} readOnly className="mr-2 align-middle" aria-label={node.task ? 'Done' : 'Not done'} />
            ) : null}
            {inline(node.text, projectKey, `${key}-${depth}-${i}`)}
            {node.children.length ? draw(node.children, depth + 1) : null}
          </li>
        ))}
      </Tag>
    );
  };
  return draw(root, 0);
}

export function Markdown({ source, projectKey, emptyText }: { source: string | null | undefined; projectKey?: string; emptyText?: string }) {
  const text = (source ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) {
    return emptyText ? <p className="text-[13px] italic text-[color:var(--text-disabled)]">{emptyText}</p> : null;
  }

  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockIndex = 0;
  const nextKey = () => `b${blockIndex++}`;

  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i += 1;
      blocks.push(
        <pre key={nextKey()} className="md-pre">
          <code>{body.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const key = nextKey();
      const content = inline(heading[2], projectKey, key);
      const Tag = `h${Math.min(level, 6)}` as 'h1';
      blocks.push(
        <Tag key={key} className={`md-h${level}`}>
          {content}
        </Tag>,
      );
      i += 1;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push(<hr key={nextKey()} className="md-hr" />);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push(
        <blockquote key={nextKey()} className="md-quote">
          <Markdown source={body.join('\n')} projectKey={projectKey} />
        </blockquote>,
      );
      continue;
    }

    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const split = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const header = split(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(split(lines[i++]));
      const key = nextKey();
      blocks.push(
        <div key={key} className="overflow-x-auto">
          <table className="md-table">
            <thead>
              <tr>
                {header.map((cell, c) => (
                  <th key={c}>{inline(cell, projectKey, `${key}-h${c}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {header.map((_, c) => (
                    <td key={c}>{inline(row[c] ?? '', projectKey, `${key}-${r}-${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const listPattern = /^(\s*)([-*+]|\d+[.)])\s+(\[( |x|X)\]\s+)?(.*)$/;
    if (listPattern.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length && (listPattern.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const match = listPattern.exec(lines[i]);
        if (match) {
          items.push({
            indent: match[1].replace(/\t/g, '    ').length,
            ordered: /\d/.test(match[2]),
            task: match[3] ? match[4].toLowerCase() === 'x' : null,
            text: match[5],
          });
        } else {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
        }
        i += 1;
      }
      blocks.push(<Fragment key={nextKey()}>{renderList(items, projectKey, `l${blockIndex}`)}</Fragment>);
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|>\s?|\s*([-*+]|\d+[.)])\s+)/.test(lines[i]) &&
      !/^\s*\|.*\|\s*$/.test(lines[i])
    ) {
      paragraph.push(lines[i++]);
    }
    const key = nextKey();
    blocks.push(
      <p key={key} className="md-p">
        {paragraph.map((part, p) => (
          <Fragment key={p}>
            {p > 0 ? <br /> : null}
            {inline(part, projectKey, `${key}-${p}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="markdown">{blocks}</div>;
}

/** A markdown field with Write / Preview tabs, ADO's rich-text area stand-in. */
export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  minRows = 6,
  projectKey,
  autoFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minRows?: number;
  projectKey?: string;
  autoFocus?: boolean;
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  return (
    <div className="rounded-sm border border-[color:var(--line-strong)] bg-[color:var(--surface)] focus-within:border-[color:var(--accent)]">
      <div className="flex items-center gap-1 border-b border-[color:var(--line)] px-1">
        {(['write', 'preview'] as const).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setTab(name)}
            className="pivot h-8 text-[13px]"
            data-selected={tab === name}
          >
            {name === 'write' ? 'Write' : 'Preview'}
          </button>
        ))}
        <span className="ml-auto pr-2 text-[11px] text-[color:var(--text-disabled)]">Markdown supported · #id links a work item</span>
      </div>
      {tab === 'write' ? (
        <textarea
          autoFocus={autoFocus}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          rows={Math.max(minRows, Math.min(30, value.split('\n').length + 1))}
          className="block w-full resize-y border-0 px-3 py-2 font-mono text-[13px] leading-5 outline-none focus:outline-none"
          style={{ outline: 'none' }}
        />
      ) : (
        <div className="min-h-[120px] px-3 py-2">
          <Markdown source={value} projectKey={projectKey} emptyText="Nothing to preview" />
        </div>
      )}
    </div>
  );
}

/**
 * A rich-text field the way Azure DevOps shows one: formatted text that turns
 * into an editor when clicked. Read-only fields never switch.
 */
export function MarkdownField({
  value,
  onChange,
  placeholder,
  minRows = 6,
  projectKey,
  disabled = false,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minRows?: number;
  projectKey?: string;
  disabled?: boolean;
  label: string;
}) {
  const [editing, setEditing] = useState(false);

  if (editing && !disabled) {
    return (
      <div
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            setEditing(false);
          }
        }}
      >
        <MarkdownEditor value={value} onChange={onChange} placeholder={placeholder} minRows={minRows} projectKey={projectKey} autoFocus />
        <div className="mt-1 flex justify-end">
          <button type="button" className="link text-[12px]" onClick={() => setEditing(false)}>
            Done editing
          </button>
        </div>
      </div>
    );
  }

  const empty = !value.trim();
  return (
    <div
      role={disabled ? undefined : 'button'}
      tabIndex={disabled ? undefined : 0}
      aria-label={disabled ? undefined : `Edit ${label}`}
      onClick={(event) => {
        // Following a link inside the text must not open the editor.
        if (disabled || (event.target as HTMLElement).closest('a, input')) return;
        setEditing(true);
      }}
      onKeyDown={(event) => {
        if (!disabled && (event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
          event.preventDefault();
          setEditing(true);
        }
      }}
      className={`rich-field min-h-[64px] px-3 py-2 ${disabled ? '' : 'cursor-text'}`}
      data-readonly={disabled}
    >
      {empty ? (
        <p className="text-[13px] italic text-[color:var(--text-disabled)]">{disabled ? 'Empty' : placeholder ?? 'Click to add'}</p>
      ) : (
        <Markdown source={value} projectKey={projectKey} />
      )}
    </div>
  );
}
