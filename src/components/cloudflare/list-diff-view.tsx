'use client';

import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import type { ListDiff } from '@/lib/cf-lists/diff';

// Rendering thousands of nodes freezes the page: each column shows the first MAX_ROWS matches.
const MAX_ROWS = 500;

function Column({ title, tone, items }: { title: string; tone: 'add' | 'remove'; items: string[] }) {
  const shown = items.slice(0, MAX_ROWS);
  return (
    <div className="min-w-0 rounded-md border">
      <div className={`border-b px-3 py-1.5 text-sm font-medium ${tone === 'add' ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
        {tone === 'add' ? '+' : '−'} {title} ({items.length})
      </div>
      <div className="max-h-72 overflow-y-auto p-2 font-mono text-xs space-y-0.5">
        {items.length === 0 && <p className="text-muted-foreground">None</p>}
        {shown.map((h) => (
          <div key={h} className="truncate" title={h}>{h}</div>
        ))}
        {items.length > shown.length && (
          <p className="pt-1 text-muted-foreground">+{items.length - shown.length} more (refine the filter)</p>
        )}
      </div>
    </div>
  );
}

export function ListDiffView({ diff }: { diff: ListDiff }) {
  const [filter, setFilter] = React.useState('');
  const q = filter.trim().toLowerCase();
  const add = q ? diff.toAdd.filter((h) => h.toLowerCase().includes(q)) : diff.toAdd;
  const remove = q ? diff.toRemove.filter((h) => h.toLowerCase().includes(q)) : diff.toRemove;
  return (
    <div className="space-y-2">
      <Input placeholder="Filter hostnames..." value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Column title="Additions" tone="add" items={add} />
        <Column title="Removals" tone="remove" items={remove} />
      </div>
    </div>
  );
}

export interface DiffDialogState {
  title: string;
  description?: string;
  diff: ListDiff;
  reason?: string;
  /** Shown above the diff, e.g. when a 409 replaced it. */
  notice?: string;
  error?: string;
  confirmLabel?: string;
  /** Absent: read-only view. */
  canConfirm: boolean;
}

export function DiffDialog({
  state, busy, onConfirm, onClose,
}: {
  state: DiffDialogState | null;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={!!state} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-3xl">
        {state && (
          <>
            <DialogHeader>
              <DialogTitle>{state.title}</DialogTitle>
              {state.description && <DialogDescription>{state.description}</DialogDescription>}
            </DialogHeader>
            {state.reason && <p className="text-sm text-amber-700 dark:text-amber-400">{state.reason}</p>}
            {state.notice && (
              <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                {state.notice}
              </p>
            )}
            {state.error && <p className="text-sm text-destructive">{state.error}</p>}
            <ListDiffView diff={state.diff} />
            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={busy}>{state.canConfirm ? 'Cancel' : 'Close'}</Button>
              {state.canConfirm && (
                <Button onClick={onConfirm} disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {state.confirmLabel ?? 'Apply'}
                </Button>
              )}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
