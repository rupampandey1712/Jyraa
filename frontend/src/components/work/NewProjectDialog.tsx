'use client';

import { FormEvent, useState } from 'react';
import { projectAPI } from '@/lib/api';
import { errorMessage } from '@/lib/work';
import { Dialog, Field, MessageBar } from '@/components/work/ui';

/** Suggest a key from the name: initials for multi-word names, else the first letters. */
export function suggestKey(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '';
  const key = words.length > 1 ? words.map((word) => word[0]).join('') : words[0].slice(0, 4);
  return key.slice(0, 10);
}

export function NewProjectForm({ onCreated, onCancel }: { onCreated: (key: string) => void; onCancel?: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!name.trim() || !key) return;
    setBusy(true);
    setError(null);
    try {
      const response = await projectAPI.create({ project_key: key, name: name.trim(), description: description.trim() || undefined });
      onCreated(response.data.project_key);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not create the project'));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      {error ? <MessageBar onDismiss={() => setError(null)}>{error}</MessageBar> : null}
      <Field label="Project name *">
        <input
          autoFocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (!keyEdited) setKey(suggestKey(event.target.value));
          }}
          placeholder="e.g. Customer Portal"
          maxLength={200}
          className="h-8 w-full px-2 text-[13px]"
        />
      </Field>
      <Field label="Key *">
        <input
          value={key}
          onChange={(event) => {
            setKeyEdited(true);
            setKey(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10));
          }}
          placeholder="CP"
          className="h-8 w-40 px-2 font-mono text-[13px]"
        />
        <span className="mt-1 block text-[12px] text-[color:var(--text-secondary)]">Prefixes work item keys ({key || 'KEY'}-1). Letters and numbers, up to 10; can&apos;t be changed later.</span>
      </Field>
      <Field label="Description">
        <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} placeholder="What is this project for?" className="w-full px-2 py-1.5 text-[13px]" />
      </Field>
      <div className="rounded-sm bg-[color:var(--neutral-4)] px-3 py-2 text-[12px] text-[color:var(--text-secondary)]">
        Work item process: <span className="font-semibold text-[color:var(--text-primary)]">Agile</span> (Epic › Feature › User Story / Bug › Task). Three two-week sprints are created to start with.
      </div>
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <button type="button" className="button-secondary h-8 px-4 text-[13px]" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button type="submit" className="button-primary h-8 px-4 text-[13px]" disabled={busy || !name.trim() || !key}>
          {busy ? 'Creating…' : 'Create'}
        </button>
      </div>
    </form>
  );
}

export function NewProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  return (
    <Dialog title="Create new project" onClose={onClose} width={520}>
      <NewProjectForm onCreated={onCreated} onCancel={onClose} />
    </Dialog>
  );
}
