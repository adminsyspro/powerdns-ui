'use client';

import * as React from 'react';
import { Loader2, Eraser } from 'lucide-react';
import { Button } from '@/components/ui/button';
import * as api from '@/lib/api';
import type { ZoneFlushResult } from '@/lib/api';

const RESULT_MS = 5000;

/** Manual "flush this zone from the internal resolver caches" button. Renders nothing unless a target is active. */
export function FlushZoneButton({ zone }: { zone: string }) {
  const [available, setAvailable] = React.useState(false);
  const [flushing, setFlushing] = React.useState(false);
  const [results, setResults] = React.useState<{ id: string; text: string; ok: boolean }[] | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  React.useEffect(() => {
    let cancelled = false;
    setAvailable(false);
    void api.fetchZoneFlushAvailability(zone).then((res) => {
      if (!cancelled) setAvailable(res.data?.available === true);
    });
    return () => { cancelled = true; };
  }, [zone]);

  const show = (items: { id: string; text: string; ok: boolean }[]) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setResults(items);
    timerRef.current = setTimeout(() => setResults(null), RESULT_MS);
  };

  const handleFlush = async () => {
    setFlushing(true);
    setResults(null);
    const res = await api.flushZoneResolvers(zone);
    setFlushing(false);
    if (res.error || !res.data) {
      show([{ id: 'error', text: res.error ?? 'Flush failed', ok: false }]);
      return;
    }
    show(res.data.map((r: ZoneFlushResult) => ({ id: r.targetId, text: `${r.targetName}: ${r.message}`, ok: r.ok })));
  };

  if (!available) return null;

  return (
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" className="h-9" onClick={() => void handleFlush()} disabled={flushing}>
        {flushing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Eraser className="mr-2 h-4 w-4" />}
        {flushing ? 'Flushing…' : 'Flush resolver cache'}
      </Button>
      {results && (
        <div className="text-xs" role="status">
          {results.map((r) => (
            <div key={r.id} className={r.ok ? 'text-green-600 dark:text-green-400' : 'text-destructive'}>{r.text}</div>
          ))}
        </div>
      )}
    </div>
  );
}
