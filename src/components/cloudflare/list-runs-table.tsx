'use client';

import * as React from 'react';
import { Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ListDiffView } from './list-diff-view';
import type { ListRun } from '@/lib/cf-lists/store';

const OUTCOME_CLASS: Record<string, string> = {
  applied: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
  simulated: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  noop: 'bg-muted text-muted-foreground',
  blocked: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
  'invalid-source': 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
  failed: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200',
};

export function ListRunsTable({
  runs, onRollback, disabled,
}: {
  runs: ListRun[];
  onRollback: () => void;
  disabled: boolean;
}) {
  const [openId, setOpenId] = React.useState<string | null>(null);
  // Rollback targets the most recent applied run (runs come newest first).
  const lastApplied = runs.find((r) => r.outcome === 'applied');

  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Date</TableHead>
          <TableHead>Trigger</TableHead>
          <TableHead>Actor</TableHead>
          <TableHead>Result</TableHead>
          <TableHead>Changes</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((r) => (
          <React.Fragment key={r.id}>
            <TableRow className="cursor-pointer" onClick={() => setOpenId(openId === r.id ? null : r.id)}>
              <TableCell className="whitespace-nowrap">{new Date(r.ts * 1000).toLocaleString()}</TableCell>
              <TableCell>{r.trigger}</TableCell>
              <TableCell>{r.actorName}</TableCell>
              <TableCell>
                <Badge className={OUTCOME_CLASS[r.outcome] ?? ''} title={r.error ?? undefined}>{r.outcome}</Badge>
              </TableCell>
              <TableCell className="whitespace-nowrap font-mono text-xs">+{r.added.length} / &minus;{r.removed.length}</TableCell>
              <TableCell className="text-right">
                {lastApplied?.id === r.id && (
                  <Button
                    size="sm" variant="outline" disabled={disabled}
                    onClick={(e) => { e.stopPropagation(); onRollback(); }}
                  >
                    <Undo2 className="mr-1 h-3.5 w-3.5" />Roll back
                  </Button>
                )}
              </TableCell>
            </TableRow>
            {openId === r.id && (
              <TableRow>
                <TableCell colSpan={6} className="bg-muted/30">
                  {r.error && <p className="mb-2 text-sm text-destructive">{r.error}</p>}
                  <ListDiffView diff={{ toAdd: r.added, toRemove: r.removed }} />
                </TableCell>
              </TableRow>
            )}
          </React.Fragment>
        ))}
      </TableBody>
    </Table>
  );
}
