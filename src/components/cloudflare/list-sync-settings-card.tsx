'use client';

import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cfFetch } from './cf-api';
import type { ListSyncSettings } from '@/lib/cf-lists/settings';

const MIN = 1;
const MAX = 1440;

// Background sync settings (enabled + interval), stored server-side and read by
// the worker on every tick: changes apply without a restart.
export function ListSyncSettingsCard() {
  const [saved, setSaved] = React.useState<ListSyncSettings | null>(null);
  const [enabled, setEnabled] = React.useState(true);
  const [interval, setIntervalValue] = React.useState('5');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [info, setInfo] = React.useState<string | null>(null);

  const apply = (s: ListSyncSettings) => {
    setSaved(s);
    setEnabled(s.enabled);
    setIntervalValue(String(s.intervalMinutes));
  };

  React.useEffect(() => {
    void cfFetch<ListSyncSettings>('/api/cf-waf/settings').then((res) => {
      if (res.ok && res.data) apply(res.data);
      else setError(res.error);
    });
  }, []);

  const minutes = Number(interval);
  const intervalValid = Number.isInteger(minutes) && minutes >= MIN && minutes <= MAX;
  const dirty = saved !== null && (enabled !== saved.enabled || minutes !== saved.intervalMinutes);

  const save = async () => {
    setSaving(true);
    setError(null);
    setInfo(null);
    const res = await cfFetch<ListSyncSettings>('/api/cf-waf/settings', {
      method: 'PUT',
      body: { enabled, intervalMinutes: minutes },
    });
    setSaving(false);
    if (res.ok && res.data) {
      apply(res.data);
      setInfo('Saved. The next cycle uses these settings.');
    } else {
      setError(res.error);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Background sync</CardTitle>
        <CardDescription>
          Recomputes every list from PowerDNS on a schedule, and right after DNS changes made through this app.
          When disabled, nothing runs automatically; Simulate, Apply and Roll back still work.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {saved === null && !error ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <div className="flex flex-wrap items-end gap-6">
            <div className="flex items-center gap-2">
              <Switch id="cf-list-sync-enabled" checked={enabled} onCheckedChange={setEnabled} />
              <Label htmlFor="cf-list-sync-enabled">{enabled ? 'Enabled' : 'Disabled'}</Label>
            </div>
            <div className="space-y-1">
              <Label htmlFor="cf-list-sync-interval">Run every (minutes)</Label>
              <Input
                id="cf-list-sync-interval"
                type="number"
                min={MIN}
                max={MAX}
                step={1}
                className="w-28"
                value={interval}
                disabled={!enabled}
                onChange={(e) => setIntervalValue(e.target.value)}
              />
            </div>
            <Button size="sm" onClick={save} disabled={!dirty || !intervalValid || saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
            {!intervalValid && <p className="text-sm text-destructive">Between {MIN} and {MAX} minutes.</p>}
          </div>
        )}
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        {info && <p className="mt-2 text-sm text-green-700 dark:text-green-400">{info}</p>}
      </CardContent>
    </Card>
  );
}
