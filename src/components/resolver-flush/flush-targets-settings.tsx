'use client';

import * as React from 'react';
import { Loader2, Pencil, Plus, Trash2, FlaskConical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useConfirm } from '@/hooks/use-confirm';
import * as api from '@/lib/api';
import type { FlushTargetView } from '@/lib/resolver-flush/store';
import type { FlushTargetKind, HttpConfig, HttpMethod, UnboundConfig } from '@/lib/resolver-flush/types';

const PEM_CLASS = 'min-h-[110px] font-mono text-xs';

function address(t: FlushTargetView): string {
  if (t.kind === 'unbound') {
    const c = t.config as UnboundConfig;
    return `${c.host}:${c.port}`;
  }
  const url = (t.config as HttpConfig).urlTemplate ?? '';
  // Credentials never belong in the URL, but never display them if someone typed them.
  return url.replace(/^(\w+:\/\/)[^/@]*@/, '$1');
}

function ago(ts: number | null): string {
  if (!ts) return 'never';
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function FlushTargetsSettings() {
  const { confirm, ConfirmDialog } = useConfirm();
  const [targets, setTargets] = React.useState<FlushTargetView[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<{ open: boolean; kind: FlushTargetKind; target: FlushTargetView | null }>(
    { open: false, kind: 'unbound', target: null },
  );

  const load = React.useCallback(async () => {
    const res = await api.fetchFlushTargets();
    if (res.data) { setTargets(res.data); setLoadFailed(false); }
    else { setLoadFailed(true); if (res.error) setError(res.error); }
    setLoading(false);
  }, []);

  React.useEffect(() => { void load(); }, [load]);

  const patch = async (t: FlushTargetView, input: api.FlushTargetInput) => {
    setError(null);
    setBusyId(t.id);
    const res = await api.updateFlushTarget(t.id, input);
    setBusyId(null);
    await load();
    if (res.error) setError(res.error);
  };

  const test = async (t: FlushTargetView) => {
    setError(null);
    setBusyId(t.id);
    const res = await api.testFlushTarget(t.id);
    setBusyId(null);
    await load();
    if (res.error) setError(res.error);
  };

  const remove = async (t: FlushTargetView) => {
    const ok = await confirm({
      title: 'Delete target',
      description: `Delete the resolver flush target "${t.name}"?`,
      confirmLabel: 'Delete',
      variant: 'destructive',
    });
    if (!ok) return;
    setError(null);
    setBusyId(t.id);
    const res = await api.deleteFlushTarget(t.id);
    setBusyId(null);
    await load();
    if (res.error) setError(res.error);
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle>Resolver cache</CardTitle>
            <CardDescription>Flushes the zone on your internal resolvers after every change made through this app.</CardDescription>
          </div>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setDialog({ open: true, kind: 'unbound', target: null })}>
              <Plus className="mr-1 h-4 w-4" /> Unbound target
            </Button>
            <Button size="sm" variant="outline" onClick={() => setDialog({ open: true, kind: 'http', target: null })}>
              <Plus className="mr-1 h-4 w-4" /> HTTP target
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : loadFailed && targets.length === 0 ? null : targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">No target configured.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>Auto</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead>Last test</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {targets.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-medium">{t.name}</TableCell>
                  <TableCell>{t.kind === 'unbound' ? 'Unbound' : 'HTTP'}</TableCell>
                  <TableCell className="font-mono text-xs break-all">{address(t)}</TableCell>
                  <TableCell>
                    <Switch checked={t.autoFlush} disabled={busyId === t.id} aria-label={`Auto flush for ${t.name}`}
                      onCheckedChange={(v) => void patch(t, { autoFlush: v })} />
                  </TableCell>
                  <TableCell>
                    <Switch checked={t.enabled} disabled={busyId === t.id} aria-label={`Enable ${t.name}`}
                      onCheckedChange={(v) => void patch(t, { enabled: v })} />
                  </TableCell>
                  <TableCell>
                    {t.lastTestAt === null ? (
                      <span className="text-sm text-muted-foreground">never</span>
                    ) : (
                      <div className="space-y-0.5">
                        <Badge variant={t.lastTestOk ? 'secondary' : 'destructive'}>{t.lastTestOk ? 'OK' : 'Failed'}</Badge>
                        <div className="text-xs text-muted-foreground">{ago(t.lastTestAt)}{t.lastTestOk ? '' : ` · ${t.lastTestMsg ?? ''}`}</div>
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button variant="ghost" size="sm" disabled={busyId === t.id} onClick={() => void test(t)}>
                      {busyId === t.id ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-1 h-4 w-4" />} Test
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setDialog({ open: true, kind: t.kind, target: t })}>
                      <Pencil className="mr-1 h-4 w-4" /> Edit
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busyId === t.id} onClick={() => void remove(t)}>
                      <Trash2 className="mr-1 h-4 w-4" /> Delete
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <TargetDialog
        open={dialog.open}
        kind={dialog.kind}
        target={dialog.target}
        onClose={() => setDialog((d) => ({ ...d, open: false }))}
        onSaved={() => { setDialog((d) => ({ ...d, open: false })); setError(null); void load(); }}
      />
      <ConfirmDialog />
    </Card>
  );
}

function TargetDialog({ open, kind, target, onClose, onSaved }: {
  open: boolean;
  kind: FlushTargetKind;
  /** null: create. */
  target: FlushTargetView | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = React.useState('');
  const [enabled, setEnabled] = React.useState(true);
  const [autoFlush, setAutoFlush] = React.useState(true);
  // Unbound
  const [host, setHost] = React.useState('');
  const [port, setPort] = React.useState('8953');
  const [serverCert, setServerCert] = React.useState('');
  const [clientCert, setClientCert] = React.useState('');
  const [clientKey, setClientKey] = React.useState('');
  // HTTP
  const [urlTemplate, setUrlTemplate] = React.useState('');
  const [method, setMethod] = React.useState<HttpMethod>('GET');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [caCert, setCaCert] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const editing = target !== null;

  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setClientCert(''); setClientKey(''); setPassword('');
    setName(target?.name ?? '');
    setEnabled(target?.enabled ?? true);
    setAutoFlush(target?.autoFlush ?? true);
    if (kind === 'unbound') {
      const c = target?.config as UnboundConfig | undefined;
      setHost(c?.host ?? ''); setPort(String(c?.port ?? 8953)); setServerCert(c?.serverCert ?? '');
    } else {
      const c = target?.config as HttpConfig | undefined;
      setUrlTemplate(c?.urlTemplate ?? ''); setMethod(c?.method ?? 'GET');
      setUsername(c?.username ?? ''); setCaCert(c?.caCert ?? '');
    }
  }, [open, kind, target]);

  const save = async () => {
    setSaving(true);
    setError(null);
    const config: Record<string, unknown> = kind === 'unbound'
      ? { host: host.trim(), ...(port.trim() ? { port: Number(port) } : {}), serverCert }
      : { urlTemplate: urlTemplate.trim(), method, username: username.trim(), caCert };
    // Empty secrets are sent as-is: on edit the server keeps the stored value.
    const secrets: Record<string, unknown> = kind === 'unbound' ? { clientCert, clientKey } : { password };
    const res = target
      ? await api.updateFlushTarget(target.id, { name, enabled, autoFlush, config, secrets })
      : await api.createFlushTarget({ name, kind, enabled, autoFlush, config, secrets });
    setSaving(false);
    if (res.error) { setError(res.error); return; }
    onSaved();
  };

  const storedHint = (has: boolean | undefined) => (editing
    ? (has ? 'stored — leave empty to keep the current one' : 'not set')
    : undefined);
  const keepCert = storedHint(target?.hasClientCert);
  const keepKey = storedHint(target?.hasClientKey);
  const keepPass = storedHint(target?.hasPassword);
  const insecureAuth = kind === 'http' && !!username.trim() && /^http:\/\//i.test(urlTemplate.trim());

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit' : 'Add'} {kind === 'unbound' ? 'Unbound' : 'HTTP'} target</DialogTitle>
          <DialogDescription>
            {kind === 'unbound'
              ? 'Generated by unbound-control-setup: unbound_server.pem, unbound_control.pem, unbound_control.key. Enable remote-control on the resolver and allow port 8953 from this server only.'
              : 'Calls an HTTP endpoint once per flushed zone; a 2xx status means success.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ft-name">Name</Label>
            <Input id="ft-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="unbound-1" />
          </div>

          {kind === 'unbound' ? (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <Label htmlFor="ft-host">Host</Label>
                  <Input id="ft-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.0.2.53" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ft-port">Port</Label>
                  <Input id="ft-port" type="number" value={port} onChange={(e) => setPort(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ft-scert">Server certificate</Label>
                <Textarea id="ft-scert" className={PEM_CLASS} value={serverCert} onChange={(e) => setServerCert(e.target.value)}
                  placeholder="-----BEGIN CERTIFICATE-----" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ft-ccert">Client certificate</Label>
                <Textarea id="ft-ccert" className={PEM_CLASS} value={clientCert} onChange={(e) => setClientCert(e.target.value)}
                  placeholder="-----BEGIN CERTIFICATE-----" />
                {keepCert && <p className="text-xs text-muted-foreground">{keepCert}</p>}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ft-ckey">Client key</Label>
                <Textarea id="ft-ckey" className={PEM_CLASS} value={clientKey} onChange={(e) => setClientKey(e.target.value)}
                  placeholder="-----BEGIN PRIVATE KEY-----" />
                {keepKey && <p className="text-xs text-muted-foreground">{keepKey}</p>}
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="ft-url">URL</Label>
                <Input id="ft-url" value={urlTemplate} onChange={(e) => setUrlTemplate(e.target.value)}
                  placeholder="https://flush.example/api/{zone}" />
                <p className="text-xs text-muted-foreground">{'{zone}'} is replaced by the zone name</p>
              </div>
              <div className="space-y-1.5">
                <Label>Method</Label>
                <Select value={method} onValueChange={(v) => setMethod(v as HttpMethod)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GET">GET</SelectItem>
                    <SelectItem value="POST">POST</SelectItem>
                    <SelectItem value="DELETE">DELETE</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="ft-user">Username</Label>
                  <Input id="ft-user" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="ft-pass">Password</Label>
                  <Input id="ft-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
                  {keepPass && <p className="text-xs text-muted-foreground">{keepPass}</p>}
                </div>
              </div>
              {insecureAuth && (
                <p className="text-sm text-destructive">Credentials will be sent unencrypted (the URL starts with http://).</p>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="ft-ca">CA certificate (optional)</Label>
                <Textarea id="ft-ca" className={PEM_CLASS} value={caCert} onChange={(e) => setCaCert(e.target.value)}
                  placeholder="-----BEGIN CERTIFICATE-----" />
                <p className="text-xs text-muted-foreground">Trusted instead of the system CAs when set.</p>
              </div>
            </>
          )}

          <div className="flex items-center justify-between">
            <Label htmlFor="ft-enabled">Enabled</Label>
            <Switch id="ft-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="ft-auto">Flush automatically after changes</Label>
            <Switch id="ft-auto" checked={autoFlush} onCheckedChange={setAutoFlush} />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving || !name.trim()}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
