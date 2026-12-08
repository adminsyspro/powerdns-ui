'use client';

import * as React from 'react';
import { Loader2, Trash2, Pencil, CheckCircle2, KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useConfirm } from '@/hooks/use-confirm';
import * as api from '@/lib/api';
import type { AcmeAccount } from '@/lib/certs/types';

const ACCOUNT_STATUS: Record<string, string> = {
  registered: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200',
  unregistered: 'bg-muted text-muted-foreground',
  error: 'bg-destructive/10 text-destructive',
};

const LE_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory';

type FormState = {
  name: string; directoryUrl: string; caType: 'letsencrypt' | 'step-ca' | 'other';
  contactEmail: string; eabKid: string; eabHmacKey: string;
  rootPem: string; rootFingerprintSha256: string;
  propagationMode: 'authoritative' | 'resolver' | 'delay'; propagationResolver: string; tosAgreed: boolean;
};

const EMPTY: FormState = {
  name: '', directoryUrl: LE_STAGING, caType: 'letsencrypt', contactEmail: '',
  eabKid: '', eabHmacKey: '', rootPem: '', rootFingerprintSha256: '',
  propagationMode: 'authoritative', propagationResolver: '', tosAgreed: false,
};

export function AcmeAccountsTab({ onChange }: { onChange: () => void }) {
  const [accounts, setAccounts] = React.useState<AcmeAccount[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<AcmeAccount | null>(null);
  const [form, setForm] = React.useState<FormState>(EMPTY);
  const [busy, setBusy] = React.useState(false);
  const { confirm, ConfirmDialog } = useConfirm();

  const load = React.useCallback(async () => {
    const r = await api.fetchAcmeAccounts();
    if (r.error) setError(r.error); else setAccounts(r.data ?? []);
    setLoading(false);
    onChange();
  }, [onChange]);

  React.useEffect(() => { void load(); }, [load]);

  function openCreate() { setEditing(null); setForm(EMPTY); setError(''); setDialogOpen(true); }
  function openEdit(a: AcmeAccount) {
    setEditing(a);
    setForm({
      name: a.name, directoryUrl: a.directoryUrl, caType: a.caType,
      contactEmail: a.contactEmail ?? '', eabKid: a.eabKid ?? '', eabHmacKey: '',
      rootPem: '', rootFingerprintSha256: a.rootFingerprintSha256 ?? '',
      propagationMode: a.propagationMode, propagationResolver: a.propagationResolver ?? '', tosAgreed: a.tosAgreed,
    });
    setError(''); setDialogOpen(true);
  }

  async function onSubmit() {
    setError('');
    if (!form.name.trim() || !form.directoryUrl.trim()) { setError('Name and directory URL required.'); return; }
    setBusy(true);
    // AcmeAccountPatch has no `caType` field (immutable after creation), so the
    // common payload below is shared and `caType` is added only for create.
    const common = {
      name: form.name.trim(),
      directoryUrl: form.directoryUrl.trim(),
      contactEmail: form.contactEmail.trim() || undefined,
      eabKid: form.eabKid.trim() || undefined,
      eabHmacKey: form.eabHmacKey.trim() || undefined,
      rootPem: form.caType !== 'letsencrypt' ? (form.rootPem.trim() || undefined) : undefined,
      rootFingerprintSha256: form.caType !== 'letsencrypt' ? (form.rootFingerprintSha256.trim() || undefined) : undefined,
      propagationMode: form.propagationMode,
      propagationResolver: form.propagationMode === 'resolver' ? (form.propagationResolver.trim() || undefined) : undefined,
      tosAgreed: form.tosAgreed,
    };
    const res = editing
      ? await api.updateAcmeAccountApi(editing.id, common)
      : await api.createAcmeAccountApi({ ...common, caType: form.caType });
    setBusy(false);
    if (res.error) { setError(res.error); return; }
    setDialogOpen(false); void load();
  }

  async function onRegister(a: AcmeAccount) {
    setError('');
    if (!a.tosAgreed) { setError(`Check the ToS agreement for "${a.name}" before registering.`); return; }
    const res = await api.registerAcmeAccountApi(a.id);
    if (res.error) setError(res.error);
    void load();
  }

  async function onDelete(a: AcmeAccount) {
    setError('');
    const ok = await confirm({
      title: `Delete account "${a.name}"?`,
      description: 'Refused if certificates still use it.',
      confirmLabel: 'Delete', variant: 'destructive',
    });
    if (!ok) return;
    const res = await api.deleteAcmeAccountApi(a.id);
    if (res.error) setError(res.error); // 409 in-use surfaces here
    else void load();
  }

  if (loading) {
    return <div className="flex items-center justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>;
  }

  return (
    <div className="space-y-4">
      {error && <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
      <div className="flex items-center justify-end">
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogTrigger asChild><Button onClick={openCreate}>Add account</Button></DialogTrigger>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle>{editing ? 'Edit account' : 'New ACME account'}</DialogTitle>
              <DialogDescription>Let&apos;s Encrypt, a private step-ca, or any ACME CA (EAB supported). For a private CA, pin its root by PEM or SHA-256 fingerprint.</DialogDescription>
            </DialogHeader>
            {error && <div className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">{error}</div>}
            <div className="space-y-4">
              <div className="space-y-2"><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-2"><Label>Directory URL</Label><Input value={form.directoryUrl} onChange={(e) => setForm({ ...form, directoryUrl: e.target.value })} /></div>
              <div className="flex gap-4">
                <div className="flex-1 space-y-2">
                  <Label>CA type</Label>
                  <Select value={form.caType} onValueChange={(v) => setForm({ ...form, caType: v as FormState['caType'] })} disabled={!!editing}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="letsencrypt">Let&apos;s Encrypt</SelectItem>
                      <SelectItem value="step-ca">step-ca (private)</SelectItem>
                      <SelectItem value="other">Other (ACME)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex-1 space-y-2"><Label>Contact email</Label><Input type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} /></div>
              </div>
              {form.caType !== 'letsencrypt' && (
                <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-3">
                  <p className="text-xs text-muted-foreground">
                    Private CA trust — provide the root PEM (recommended) <em>or</em> its SHA-256 fingerprint. Leave blank for a CA that chains to a public root.
                  </p>
                  <div className="space-y-2">
                    <Label>Root CA PEM {editing ? '(leave blank = unchanged)' : '(optional)'}</Label>
                    <Textarea
                      rows={4}
                      className="font-mono text-xs"
                      placeholder={'-----BEGIN CERTIFICATE-----\n...'}
                      value={form.rootPem}
                      onChange={(e) => setForm({ ...form, rootPem: e.target.value })}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Root SHA-256 fingerprint (optional)</Label>
                    <Input
                      className="font-mono text-xs"
                      placeholder="e.g. d73a0d…e66e2b"
                      value={form.rootFingerprintSha256}
                      onChange={(e) => setForm({ ...form, rootFingerprintSha256: e.target.value })}
                    />
                  </div>
                </div>
              )}
              <div className="flex gap-4">
                <div className="flex-1 space-y-2"><Label>EAB KID (optional)</Label><Input value={form.eabKid} onChange={(e) => setForm({ ...form, eabKid: e.target.value })} /></div>
                <div className="flex-1 space-y-2">
                  <Label>EAB HMAC key {editing ? '(leave blank = unchanged)' : '(optional)'}</Label>
                  <Input value={form.eabHmacKey} onChange={(e) => setForm({ ...form, eabHmacKey: e.target.value })} placeholder={editing && editing.hasEabHmac ? '•••••• (set)' : ''} />
                </div>
              </div>
              <div className="flex gap-4">
                <div className="flex-1 space-y-2">
                  <Label>DNS propagation</Label>
                  <Select value={form.propagationMode} onValueChange={(v) => setForm({ ...form, propagationMode: v as FormState['propagationMode'] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="authoritative">authoritative</SelectItem>
                      <SelectItem value="resolver">resolver</SelectItem>
                      <SelectItem value="delay">delay</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                {form.propagationMode === 'resolver' && (
                  <div className="flex-1 space-y-2"><Label>Resolver (IP)</Label><Input value={form.propagationResolver} onChange={(e) => setForm({ ...form, propagationResolver: e.target.value })} placeholder="e.g. 192.0.2.53" /></div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id="tos" checked={form.tosAgreed} onCheckedChange={(v) => setForm({ ...form, tosAgreed: v === true })} />
                <Label htmlFor="tos">I agree to the CA&apos;s Terms of Service (ToS)</Label>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={busy}>Cancel</Button>
              <Button onClick={onSubmit} disabled={busy}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{editing ? 'Save' : 'Create'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {accounts.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-8 text-center text-muted-foreground"><p className="text-sm">No ACME account. Add one (Let&apos;s Encrypt staging by default).</p></div>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead><TableHead>CA</TableHead><TableHead>Directory</TableHead>
                <TableHead>Status</TableHead><TableHead>ToS</TableHead><TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {accounts.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="font-medium">
                    <span className="flex items-center gap-2">
                      <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" />
                      {a.name}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{a.caType}</TableCell>
                  <TableCell className="max-w-[260px] truncate text-muted-foreground" title={a.directoryUrl}>{a.directoryUrl}</TableCell>
                  <TableCell>
                    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${ACCOUNT_STATUS[a.status] ?? 'bg-muted text-muted-foreground'}`}>{a.status}</span>
                    {a.status === 'error' && a.lastError && <div className="mt-1 text-xs text-destructive" title={a.lastError}>{a.lastError.slice(0, 60)}</div>}
                  </TableCell>
                  <TableCell>{a.tosAgreed ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : '—'}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="outline" size="sm" onClick={() => onRegister(a)} disabled={!a.tosAgreed}>Register</Button>
                      <Button variant="ghost" size="icon" title="Edit" onClick={() => openEdit(a)}><Pencil className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" title="Delete" onClick={() => onDelete(a)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <ConfirmDialog />
    </div>
  );
}
