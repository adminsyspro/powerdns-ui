'use client';

import * as React from 'react';
import { Loader2, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2, FlaskConical, Eye, History, Undo2, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConfirm } from '@/hooks/use-confirm';
import { cfFetch, type ListSyncRow, type RunResultDto } from './cf-api';
import { DiffDialog, ListDiffView, type DiffDialogState } from './list-diff-view';
import { ListRunsTable } from './list-runs-table';
import { WafAccountDialog } from './waf-account-dialog';
import { ListSyncDialog } from './list-sync-dialog';
import { ListSyncSettingsCard } from './list-sync-settings-card';
import type { ListRun, ListStatus, WafAccount } from '@/lib/cf-lists/store';
import type { ListDiff } from '@/lib/cf-lists/diff';

const STATUS: Record<ListStatus, { label: string; className: string }> = {
  'in-sync': { label: 'In sync', className: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200' },
  drift: { label: 'Drift (simulation)', className: 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200' },
  pending: { label: 'Pending confirmation', className: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200' },
  error: { label: 'Error', className: 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200' },
  never: { label: 'Never run', className: 'bg-muted text-muted-foreground' },
};

function ruleSummary(l: ListSyncRow): string {
  const n = l.rule.ips.length;
  let s = `${n} IP${n === 1 ? '' : 's'}`;
  if (l.rule.subnet) {
    const mask = l.rule.subnet.split('/')[1];
    s += ` + ${mask ? `/${mask}` : l.rule.subnet}`;
  }
  if (l.rule.wwwApex) s += ' · www';
  return s;
}

function ago(ts: number | null): string {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ts * 1000) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

type Flow = {
  kind: 'sync' | 'rollback' | 'view';
  list: ListSyncRow;
  diff: ListDiff;
  token: string;
  reason?: string;
  notice?: string;
  error?: string;
};

const STALE_NOTICE = 'The data changed since you reviewed it. This is the new diff: review it and confirm again.';

export function ListsTab() {
  const { confirm, ConfirmDialog } = useConfirm();
  const [accounts, setAccounts] = React.useState<WafAccount[]>([]);
  const [lists, setLists] = React.useState<ListSyncRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [info, setInfo] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [testMsg, setTestMsg] = React.useState<{ id: string; ok: boolean; text: string } | null>(null);

  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [runs, setRuns] = React.useState<ListRun[]>([]);

  const [accountDialog, setAccountDialog] = React.useState<{ open: boolean; account: WafAccount | null }>({ open: false, account: null });
  const [listDialog, setListDialog] = React.useState<{ open: boolean; list: ListSyncRow | null }>({ open: false, list: null });
  const [flow, setFlow] = React.useState<Flow | null>(null);
  const [flowBusy, setFlowBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    const [a, l] = await Promise.all([
      cfFetch<WafAccount[]>('/api/cf-waf/accounts'),
      cfFetch<ListSyncRow[]>('/api/cf-waf/list-syncs'),
    ]);
    if (a.ok && a.data) setAccounts(a.data);
    if (l.ok && l.data) setLists(l.data);
    setError(a.error ?? l.error ?? null);
    setLoading(false);
  }, []);

  React.useEffect(() => { load(); }, [load]);

  const selected = lists.find((l) => l.id === selectedId) ?? null;

  // History of the selected list; refreshed whenever the lists are reloaded.
  React.useEffect(() => {
    if (!selectedId) { setRuns([]); return; }
    let cancelled = false;
    cfFetch<ListRun[]>(`/api/cf-waf/list-syncs/${selectedId}/runs?limit=100`).then((res) => {
      if (!cancelled && res.ok && res.data) setRuns(res.data);
    });
    return () => { cancelled = true; };
  }, [selectedId, lists]);

  const fail = (msg: string | null) => { setInfo(null); setError(msg); };

  // ---- Simulate / apply ----
  const startSync = async (list: ListSyncRow) => {
    setBusyId(list.id);
    setError(null);
    setInfo(null);
    const res = await cfFetch<RunResultDto>(`/api/cf-waf/list-syncs/${list.id}/simulate`, { method: 'POST' });
    setBusyId(null);
    const r = res.data;
    if (!res.ok || !r) { fail(res.error ?? 'Simulation failed'); return; }
    if (r.outcome === 'invalid-source' || r.outcome === 'failed') { fail(r.reason ?? r.error ?? 'Simulation failed'); load(); return; }
    const diff = r.diff ?? { toAdd: [], toRemove: [] };
    if (diff.toAdd.length === 0 && diff.toRemove.length === 0) {
      setInfo(`${list.listName}: already in sync, nothing to change.`);
      load();
      return;
    }
    setFlow({ kind: 'sync', list, diff, token: r.token ?? '', reason: r.reason });
    load();
  };

  const startRollback = async (list: ListSyncRow) => {
    setBusyId(list.id);
    setError(null);
    setInfo(null);
    const res = await cfFetch<RunResultDto>(`/api/cf-waf/list-syncs/${list.id}/rollback`, { method: 'POST', body: {} });
    setBusyId(null);
    const r = res.data;
    if (!res.ok || !r) { fail(res.error ?? 'Rollback failed'); return; }
    const diff = r.diff ?? { toAdd: [], toRemove: [] };
    if (diff.toAdd.length === 0 && diff.toRemove.length === 0) {
      setInfo(`${list.listName}: the list already matches the previous version.`);
      return;
    }
    setFlow({ kind: 'rollback', list, diff, token: r.token ?? '' });
  };

  const confirmFlow = async () => {
    if (!flow || flow.kind === 'view') return;
    setFlowBusy(true);
    const endpoint = flow.kind === 'rollback' ? 'rollback' : 'apply';
    const res = await cfFetch<RunResultDto>(`/api/cf-waf/list-syncs/${flow.list.id}/${endpoint}`, {
      method: 'POST', body: { token: flow.token },
    });
    setFlowBusy(false);
    const r = res.data;
    if (res.status === 409 && r) {
      if (r.outcome === 'stale' && r.diff) {
        // Replace the displayed diff with the one the server now holds, then ask again.
        setFlow({ ...flow, diff: r.diff, token: r.token ?? '', reason: r.reason, notice: STALE_NOTICE, error: undefined });
      } else {
        setFlow({ ...flow, error: res.error ?? 'A sync is already running for this list, retry in a moment', notice: undefined });
      }
      return;
    }
    if (!res.ok || !r) { setFlow({ ...flow, error: res.error ?? 'Request failed', notice: undefined }); return; }
    const name = flow.list.listName;
    setFlow(null);
    if (r.outcome === 'applied') {
      setInfo(flow.kind === 'rollback'
        ? `${name}: rolled back. The list is now in simulation mode.`
        : `${name}: changes applied.`);
    } else {
      fail(`${name}: ${r.outcome}${r.reason ? ` - ${r.reason}` : ''}`);
    }
    load();
  };

  const viewDiff = (list: ListSyncRow) => {
    setSelectedId(list.id);
    if (!list.pendingDiff) { startSync(list); return; }
    setFlow({ kind: 'view', list, diff: list.pendingDiff, token: '', reason: list.pendingDiff.reason });
  };

  const rejectPending = async (list: ListSyncRow) => {
    setBusyId(list.id);
    const res = await cfFetch(`/api/cf-waf/list-syncs/${list.id}/reject-pending`, { method: 'POST' });
    setBusyId(null);
    if (!res.ok) fail(res.error);
    else { setError(null); setInfo(`${list.listName}: pending diff rejected.`); }
    load();
  };

  const deleteList = async (list: ListSyncRow) => {
    const ok = await confirm({
      title: 'Delete list sync',
      description: `Stop syncing "${list.listName}"? The Cloudflare list itself is left untouched.`,
      confirmLabel: 'Delete', variant: 'destructive',
    });
    if (!ok) return;
    const res = await cfFetch(`/api/cf-waf/list-syncs/${list.id}`, { method: 'DELETE' });
    if (!res.ok) fail(res.error); else { setError(null); if (selectedId === list.id) setSelectedId(null); }
    load();
  };

  const deleteAccount = async (a: WafAccount) => {
    const ok = await confirm({
      title: 'Delete WAF account',
      description: `Delete "${a.name}" and all of its list syncs and run history? Cloudflare lists are left untouched.`,
      confirmLabel: 'Delete', variant: 'destructive',
    });
    if (!ok) return;
    const res = await cfFetch(`/api/cf-waf/accounts/${a.id}`, { method: 'DELETE' });
    if (!res.ok) fail(res.error); else setError(null);
    load();
  };

  const testAccount = async (a: WafAccount) => {
    setTestMsg(null);
    const res = await cfFetch<{ ok: boolean; lists?: number; error?: string }>(`/api/cf-waf/accounts/${a.id}/test`, { method: 'POST' });
    if (res.data?.ok) setTestMsg({ id: a.id, ok: true, text: `Token OK (${res.data.lists ?? 0} lists visible)` });
    else setTestMsg({ id: a.id, ok: false, text: res.data?.error ?? res.error ?? 'Test failed' });
  };

  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? '?';

  const dialogState: DiffDialogState | null = !flow ? null : flow.kind === 'view'
    ? {
        title: `Pending diff - ${flow.list.listName}`, diff: flow.diff, reason: flow.reason, canConfirm: false,
      }
    : flow.kind === 'rollback'
      ? {
          title: `Roll back ${flow.list.listName}`,
          description: 'The list will switch to simulation mode so the next cycle does not undo the rollback.',
          diff: flow.diff, notice: flow.notice, error: flow.error, canConfirm: true, confirmLabel: 'Roll back',
        }
      : {
          title: `Changes for ${flow.list.listName}`,
          description: flow.list.mode === 'auto'
            ? undefined
            : 'Simulation: nothing is written unless you apply. Make sure the cron script for this list is stopped, otherwise two writers will fight over the list.',
          diff: flow.diff, reason: flow.reason, notice: flow.notice, error: flow.error, canConfirm: true, confirmLabel: 'Apply',
        };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="space-y-6">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {info && <p className="text-sm text-green-700 dark:text-green-400">{info}</p>}

        <ListSyncSettingsCard />

        {/* WAF accounts */}
        <Card>
          <CardHeader className="flex flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-base">WAF accounts</CardTitle>
              <CardDescription>Cloudflare accounts whose lists are synced from PowerDNS.</CardDescription>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={load}><RefreshCw className="mr-2 h-4 w-4" />Refresh</Button>
              <Button size="sm" onClick={() => setAccountDialog({ open: true, account: null })}>
                <Plus className="mr-2 h-4 w-4" />Account
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-2">
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : accounts.length === 0 ? (
              <p className="text-sm text-muted-foreground">No WAF account yet.</p>
            ) : accounts.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2">
                <span className="font-medium">{a.name}</span>
                <span className="text-xs text-muted-foreground">{a.accountId}</span>
                {testMsg?.id === a.id && (
                  <span className={`text-xs ${testMsg.ok ? 'text-green-600' : 'text-destructive'}`}>{testMsg.text}</span>
                )}
                <div className="ml-auto flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => testAccount(a)}><ShieldCheck className="mr-1 h-4 w-4" />Test</Button>
                  <Button variant="ghost" size="sm" onClick={() => setAccountDialog({ open: true, account: a })}><Pencil className="mr-1 h-4 w-4" />Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => deleteAccount(a)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        {/* Synced lists */}
        <Card>
          <CardHeader className="flex flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-base">Synced lists</CardTitle>
              <CardDescription>Cloudflare hostname lists kept in line with PowerDNS A records.</CardDescription>
            </div>
            <Button size="sm" disabled={accounts.length === 0} onClick={() => setListDialog({ open: true, list: null })}>
              <Plus className="mr-2 h-4 w-4" />List
            </Button>
          </CardHeader>
          <CardContent>
            {lists.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {accounts.length === 0 ? 'Add a WAF account first.' : 'No list synced yet.'}
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>CF list</TableHead>
                    <TableHead>Rule</TableHead>
                    <TableHead>Mode</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Items</TableHead>
                    <TableHead>Last run</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lists.map((l) => {
                    const st = STATUS[l.status] ?? STATUS.never;
                    const badge = <Badge className={st.className}>{st.label}</Badge>;
                    return (
                      <TableRow
                        key={l.id} className="cursor-pointer" data-state={selectedId === l.id ? 'selected' : undefined}
                        onClick={() => setSelectedId(l.id)}
                      >
                        <TableCell className="font-medium">
                          {l.listName}
                          <div className="text-xs font-normal text-muted-foreground">{accountName(l.wafAccountId)}</div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{ruleSummary(l)}</TableCell>
                        <TableCell>{l.mode === 'auto' ? 'Auto' : 'Simulation'}</TableCell>
                        <TableCell>
                          {l.status === 'error' && l.statusMessage ? (
                            <Tooltip>
                              <TooltipTrigger asChild><span>{badge}</span></TooltipTrigger>
                              <TooltipContent className="max-w-sm">{l.statusMessage}</TooltipContent>
                            </Tooltip>
                          ) : badge}
                        </TableCell>
                        <TableCell>{l.itemCount ?? '-'}</TableCell>
                        <TableCell className="whitespace-nowrap">{ago(l.lastRunAt)}</TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" aria-label="Actions" disabled={busyId === l.id}>
                                {busyId === l.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => startSync(l)}><FlaskConical className="mr-2 h-4 w-4" />Simulate now</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => viewDiff(l)}><Eye className="mr-2 h-4 w-4" />View diff</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => setSelectedId(l.id)}><History className="mr-2 h-4 w-4" />History</DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => startRollback(l)}><Undo2 className="mr-2 h-4 w-4" />Roll back</DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem onSelect={() => setListDialog({ open: true, list: l })}><Pencil className="mr-2 h-4 w-4" />Edit</DropdownMenuItem>
                              <DropdownMenuItem className="text-destructive" onSelect={() => deleteList(l)}><Trash2 className="mr-2 h-4 w-4" />Delete</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Detail */}
        {selected && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{selected.listName}</CardTitle>
              <CardDescription>
                {accountName(selected.wafAccountId)} &middot; PDNS connection: {selected.connectionName ?? 'missing'} &middot; max removals {selected.maxRemovals}, max change {selected.maxChangePct} %
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {selected.pendingDiff && (
                <div className="space-y-3 rounded-md border border-red-300 bg-red-50 p-3 dark:border-red-800 dark:bg-red-950">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="mr-auto">
                      <p className="text-sm font-medium">{selected.pendingDiff.reason}</p>
                      <p className="text-xs text-muted-foreground">{new Date(selected.pendingDiff.computedAt * 1000).toLocaleString()}</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => viewDiff(selected)}>View diff</Button>
                    <Button size="sm" disabled={busyId === selected.id} onClick={() => startSync(selected)}>Apply</Button>
                    <Button size="sm" variant="outline" disabled={busyId === selected.id} onClick={() => rejectPending(selected)}>Reject</Button>
                  </div>
                  <ListDiffView diff={selected.pendingDiff} />
                </div>
              )}
              <div className="space-y-2">
                <h4 className="text-sm font-medium">History</h4>
                <ListRunsTable runs={runs} disabled={busyId === selected.id} onRollback={() => startRollback(selected)} />
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      <WafAccountDialog
        open={accountDialog.open} account={accountDialog.account}
        onClose={() => setAccountDialog({ open: false, account: null })}
        onSaved={() => { setAccountDialog({ open: false, account: null }); load(); }}
      />
      <ListSyncDialog
        open={listDialog.open} list={listDialog.list} accounts={accounts} existing={lists}
        onClose={() => setListDialog({ open: false, list: null })}
        onSaved={() => { setListDialog({ open: false, list: null }); load(); }}
      />
      <DiffDialog state={dialogState} busy={flowBusy} onConfirm={confirmFlow} onClose={() => setFlow(null)} />
      <ConfirmDialog />
    </TooltipProvider>
  );
}
