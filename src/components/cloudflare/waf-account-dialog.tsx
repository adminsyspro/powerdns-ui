'use client';

import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { cfFetch } from './cf-api';
import type { WafAccount } from '@/lib/cf-lists/store';

export function WafAccountDialog({
  open, account, onClose, onSaved,
}: {
  open: boolean;
  /** null: create. */
  account: WafAccount | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = React.useState('');
  const [accountId, setAccountId] = React.useState('');
  const [token, setToken] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [testMsg, setTestMsg] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setName(account?.name ?? '');
    setAccountId(account?.accountId ?? '');
    setToken('');
    setError(null);
    setTestMsg(null);
  }, [open, account]);

  const save = async () => {
    setSaving(true);
    setError(null);
    const res = account
      ? await cfFetch(`/api/cf-waf/accounts/${account.id}`, { method: 'PUT', body: { name, accountId, token } })
      : await cfFetch('/api/cf-waf/accounts', { method: 'POST', body: { name, accountId, token } });
    setSaving(false);
    if (!res.ok) { setError(res.error); return; }
    onSaved();
  };

  const test = async () => {
    if (!account) return;
    setTesting(true);
    setTestMsg(null);
    const res = await cfFetch<{ ok: boolean; lists?: number; error?: string }>(`/api/cf-waf/accounts/${account.id}/test`, { method: 'POST' });
    setTesting(false);
    if (res.data?.ok) setTestMsg({ ok: true, text: `Token OK (${res.data.lists ?? 0} lists visible)` });
    else setTestMsg({ ok: false, text: res.data?.error ?? res.error ?? 'Test failed' });
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{account ? 'Edit WAF account' : 'New WAF account'}</DialogTitle>
          <DialogDescription>
            A Cloudflare account and an API token allowed to read and edit its account-level lists.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="waf-name">Name</Label>
            <Input id="waf-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="waf-account-id">Cloudflare account ID</Label>
            <Input id="waf-account-id" value={accountId} onChange={(e) => setAccountId(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="waf-token">API token</Label>
            <Input
              id="waf-token" type="password" autoComplete="off" value={token}
              placeholder={account ? 'leave empty to keep the current token' : ''}
              onChange={(e) => setToken(e.target.value)}
            />
            {account && <p className="text-xs text-muted-foreground">Leave empty to keep the current token.</p>}
          </div>
          {testMsg && (
            <p className={`text-sm ${testMsg.ok ? 'text-green-600' : 'text-destructive'}`}>{testMsg.text}</p>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          {account && (
            <Button type="button" variant="outline" onClick={test} disabled={testing || saving}>
              {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Test
            </Button>
          )}
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            type="button" onClick={save}
            disabled={saving || !name.trim() || !accountId.trim() || (!account && !token.trim())}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {account ? 'Save' : 'Create'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
