'use client';

import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useServerConnectionStore } from '@/stores';
import { cfFetch, type CfListSummary, type ListSyncRow } from './cf-api';
import type { IntegrationRow } from '@/lib/integrations/types';

const splitIps = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

export function ListSyncDialog({
  open, list, integrations, existing, onClose, onSaved,
}: {
  open: boolean;
  /** null: create. */
  list: ListSyncRow | null;
  integrations: IntegrationRow[];
  /** Existing syncs, to grey out Cloudflare lists that are already synced. */
  existing: ListSyncRow[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { connections, activeConnection } = useServerConnectionStore();
  const [integrationId, setIntegrationId] = React.useState('');
  const [listId, setListId] = React.useState('');
  const [cfLists, setCfLists] = React.useState<CfListSummary[]>([]);
  const [loadingLists, setLoadingLists] = React.useState(false);
  const [connectionId, setConnectionId] = React.useState('');
  const [ips, setIps] = React.useState('');
  const [subnet, setSubnet] = React.useState('');
  const [wwwApex, setWwwApex] = React.useState(true);
  const [skipShadowed, setSkipShadowed] = React.useState(true);
  const [maxRemovals, setMaxRemovals] = React.useState('20');
  const [maxChangePct, setMaxChangePct] = React.useState('10');
  const [mode, setMode] = React.useState<'simulate' | 'auto'>('simulate');
  const [testResult, setTestResult] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setListId('');
    setCfLists([]);
    setTestResult(null);
    if (list) {
      setIntegrationId(list.integrationId);
      setConnectionId(list.connectionId);
      setIps(list.rule.ips.join(', '));
      setSubnet(list.rule.subnet ?? '');
      setWwwApex(list.rule.wwwApex);
      setSkipShadowed(list.rule.skipShadowed !== false);
      setMaxRemovals(String(list.maxRemovals));
      setMaxChangePct(String(list.maxChangePct));
      setMode(list.mode);
    } else {
      setIntegrationId(integrations[0]?.id ?? '');
      setConnectionId(integrations[0]?.connectionId ?? activeConnection?.id ?? connections[0]?.id ?? '');
      setIps('');
      setSubnet('');
      setWwwApex(true);
      setSkipShadowed(true);
      setMaxRemovals('20');
      setMaxChangePct('10');
      setMode('simulate');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, list]);

  // Cloudflare lists of the chosen account (create only).
  React.useEffect(() => {
    if (!open || list || !integrationId) return;
    let cancelled = false;
    setLoadingLists(true);
    setListId('');
    setTestResult(null);
    const integ = integrations.find((i) => i.id === integrationId);
    if (integ?.connectionId) setConnectionId(integ.connectionId);
    void cfFetch<CfListSummary[]>(`/api/cf-waf/integrations/${integrationId}/lists`).then((res) => {
      if (cancelled) return;
      setLoadingLists(false);
      if (res.ok && res.data) { setCfLists(res.data); setError(null); }
      else { setCfLists([]); setError(res.error ?? 'Failed to load Cloudflare lists'); }
    });
    return () => { cancelled = true; };
  }, [open, list, integrationId]);

  const testAccess = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await cfFetch<{ ok: boolean; lists?: number; error?: string }>(
      `/api/cf-waf/integrations/${integrationId}/test`, { method: 'POST' },
    );
    setTesting(false);
    if (res.data?.ok) setTestResult({ ok: true, text: `Access OK (${res.data.lists ?? 0} lists visible)` });
    else setTestResult({ ok: false, text: res.data?.error ?? res.error ?? 'Test failed' });
  };

  const taken = new Set(existing.map((s) => s.listId));

  const save = async () => {
    setSaving(true);
    setError(null);
    const rule = { ips: splitIps(ips), subnet: subnet.trim() || undefined, wwwApex, skipShadowed };
    const thresholds = {
      maxRemovals: maxRemovals.trim() ? Number(maxRemovals) : undefined,
      maxChangePct: maxChangePct.trim() ? Number(maxChangePct) : undefined,
    };
    const res = list
      ? await cfFetch(`/api/cf-waf/list-syncs/${list.id}`, {
          method: 'PUT',
          body: { connectionId, rule, mode, ...thresholds },
        })
      : await cfFetch('/api/cf-waf/list-syncs', {
          method: 'POST',
          body: { integrationId, connectionId, listId, rule, ...thresholds },
        });
    setSaving(false);
    if (!res.ok) { setError(res.error); return; }
    onSaved();
  };

  const valid = splitIps(ips).length > 0 && !!connectionId && (list || (!!integrationId && !!listId));

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{list ? `Edit ${list.listName}` : 'Add a list'}</DialogTitle>
          <DialogDescription>
            Hostnames of the PowerDNS A records pointing to these IPs are kept in the Cloudflare list.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 max-h-[65vh] overflow-y-auto px-1">
          {!list && (
            <>
              <div className="space-y-1.5">
                <Label>Cloudflare integration</Label>
                <div className="flex items-center gap-2">
                  <Select value={integrationId} onValueChange={setIntegrationId}>
                    <SelectTrigger className="min-w-0 flex-1 justify-between text-left"><SelectValue placeholder="Select an integration" /></SelectTrigger>
                    <SelectContent>
                      {integrations.map((i) => (
                        <SelectItem key={i.id} value={i.id}>{i.name} ({i.config.accountId})</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" variant="outline" size="sm" className="shrink-0"
                    disabled={!integrationId || testing} onClick={testAccess}>
                    {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Test lists access
                  </Button>
                </div>
                {testResult && (
                  <p className={`text-xs ${testResult.ok ? 'text-green-600' : 'text-destructive'}`}>{testResult.text}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label>Cloudflare list</Label>
                <Select value={listId} onValueChange={setListId} disabled={loadingLists || cfLists.length === 0}>
                  <SelectTrigger>
                    <SelectValue placeholder={loadingLists ? 'Loading...' : 'Select a hostname list'} />
                  </SelectTrigger>
                  <SelectContent>
                    {cfLists.map((l) => (
                      <SelectItem key={l.id} value={l.id} disabled={taken.has(l.id)}>
                        {l.name} ({l.numItems}){taken.has(l.id) ? ' - already synced' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label>PDNS connection</Label>
            <Select value={connectionId} onValueChange={setConnectionId}>
              <SelectTrigger><SelectValue placeholder="Select a connection" /></SelectTrigger>
              <SelectContent>
                {connections.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ls-ips">IPs</Label>
            <Input id="ls-ips" value={ips} placeholder="192.0.2.10, 192.0.2.11" onChange={(e) => setIps(e.target.value)} />
            <p className="text-xs text-muted-foreground">Separated by spaces or commas.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ls-subnet">Subnet (optional)</Label>
            <Input id="ls-subnet" value={subnet} placeholder="198.51.100.0/28" onChange={(e) => setSubnet(e.target.value)} />
          </div>
          <div className="flex items-center gap-2">
            <Checkbox id="ls-www" checked={wwwApex} onCheckedChange={(v) => setWwwApex(v === true)} />
            <Label htmlFor="ls-www">Add www. to bare domains</Label>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox id="ls-shadowed" className="mt-0.5" checked={skipShadowed} onCheckedChange={(v) => setSkipShadowed(v === true)} />
            <div className="space-y-0.5">
              <Label htmlFor="ls-shadowed">Ignore records hidden by a more specific zone</Label>
              <p className="text-xs text-muted-foreground">
                E.g. leftover A records under a delegated subdomain that has its own zone: PowerDNS never serves them.
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="ls-max-rem">Max removals</Label>
              <Input id="ls-max-rem" type="number" min={0} value={maxRemovals} onChange={(e) => setMaxRemovals(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ls-max-pct">Max change (%)</Label>
              <Input id="ls-max-pct" type="number" min={1} max={100} value={maxChangePct} onChange={(e) => setMaxChangePct(e.target.value)} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            A change above these thresholds is held for confirmation instead of being applied.
          </p>
          {list && (
            <div className="space-y-1.5">
              <Label>Mode</Label>
              <Select value={mode} onValueChange={(v) => setMode(v as 'simulate' | 'auto')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="simulate">Simulation (never writes)</SelectItem>
                  <SelectItem value="auto">Auto (writes to Cloudflare)</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Changing the rule puts the list back in simulation mode.</p>
            </div>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" onClick={save} disabled={saving || !valid}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {list ? 'Save' : 'Add'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
