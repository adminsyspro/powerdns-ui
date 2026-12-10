'use client';

import * as React from 'react';
import { DatabaseZap, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import * as api from '@/lib/api';
import type { ZoneFlushResult } from '@/lib/api';
import { toast } from '@/stores/toast';

const LABEL = 'Flush resolver cache';

/**
 * Manual "flush this zone from the internal resolver caches" button, icon-only
 * like the other zone header actions. The per-resolver result is shown in a
 * toast. Renders nothing unless a target is active and the user may flush.
 */
export function FlushZoneButton({ zone }: Readonly<{ zone: string }>) {
  const [available, setAvailable] = React.useState(false);
  const [flushing, setFlushing] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    setAvailable(false);
    void api.fetchZoneFlushAvailability(zone).then((res) => {
      if (!cancelled) setAvailable(res.data?.available === true);
    });
    return () => { cancelled = true; };
  }, [zone]);

  const zoneLabel = zone.replace(/\.$/, '');

  const handleFlush = async () => {
    setFlushing(true);
    const res = await api.flushZoneResolvers(zone);
    setFlushing(false);
    if (res.error || !res.data) {
      toast({ title: 'Resolver cache flush failed', description: res.error ?? zoneLabel, variant: 'destructive', duration: 8000 });
      return;
    }
    const results: ZoneFlushResult[] = res.data;
    const failed = results.filter((r) => !r.ok).length;
    toast({
      title: failed === 0
        ? 'Resolver cache flushed'
        : `Resolver cache flush: ${failed} of ${results.length} failed`,
      description: zoneLabel,
      variant: failed === 0 ? 'success' : 'destructive',
      duration: failed === 0 ? 5000 : 8000,
      lines: results.map((r) => ({ text: `${r.targetName}: ${r.ok ? 'ok' : r.message}`, ok: r.ok })),
    });
  };

  if (!available) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className="h-9 w-9"
          onClick={() => void handleFlush()}
          disabled={flushing}
          aria-label={LABEL}
        >
          {flushing ? <Loader2 className="h-4 w-4 animate-spin" /> : <DatabaseZap className="h-4 w-4" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{LABEL}</TooltipContent>
    </Tooltip>
  );
}
