// Thin client for /api/cf-waf. Unlike api.ts it keeps the JSON body of non-2xx
// answers: a 409 carries the fresh diff/token that the UI must show again.
export interface CfResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

export async function cfFetch<T>(url: string, init: { method?: string; body?: unknown } = {}): Promise<CfResponse<T>> {
  try {
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: init.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    if (res.status === 204) return { ok: true, status: 204, data: null, error: null };
    const raw = await res.text();
    let data: unknown = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      return { ok: false, status: res.status, data: null, error: `HTTP ${res.status} - unexpected non-JSON response from the server` };
    }
    const err = (data as { error?: string } | null)?.error;
    return {
      ok: res.ok,
      status: res.status,
      data: data as T,
      error: res.ok ? null : err || `HTTP ${res.status}`,
    };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : 'Network error' };
  }
}

export interface CfListSummary { id: string; name: string; kind: string; numItems: number }
export type ListSyncRow = import('@/lib/cf-lists/store').ListSync & { connectionName: string | null; integrationName: string | null };
export type RunResultDto = {
  outcome: string;
  diff?: { toAdd: string[]; toRemove: string[] };
  token?: string;
  reason?: string;
  error?: string;
};
