import { cfRequest, verifyToken } from '@/lib/integrations/cloudflare';

export interface CfListItem { id: string; hostname: string }
export interface CfListSummary { id: string; name: string; kind: string; numItems: number }

const BATCH_SIZE = 1000;
const PER_PAGE = 500;
const MAX_PAGES = 2000;
type WaitOpts = { timeoutMs?: number; pollMs?: number };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const listsPath = (accountId: string) => `/accounts/${encodeURIComponent(accountId)}/rules/lists`;
const itemsPath = (accountId: string, listId: string) => `${listsPath(accountId)}/${encodeURIComponent(listId)}/items`;

export async function listHostnameLists(token: string, accountId: string): Promise<CfListSummary[]> {
  const env = await cfRequest<Array<{ id: string; name: string; kind: string; num_items?: number }>>(
    token,
    listsPath(accountId)
  );
  return (env.result ?? [])
    .filter((l) => l.kind === 'hostname')
    .map((l) => ({ id: l.id, name: l.name, kind: l.kind, numItems: l.num_items ?? 0 }));
}

export async function getListItems(token: string, accountId: string, listId: string): Promise<CfListItem[]> {
  const out: CfListItem[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    if (seen.size >= MAX_PAGES) throw new Error(`Cloudflare list pagination exceeded ${MAX_PAGES} pages`);
    const qs = `per_page=${PER_PAGE}` + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '');
    const env = await cfRequest<Array<{ id: string; hostname?: { url_hostname?: string } }>>(
      token,
      `${itemsPath(accountId, listId)}?${qs}`
    );
    for (const it of env.result ?? []) {
      // Items without a hostname (comments, other shapes) are ignored, never managed.
      const hostname = it.hostname?.url_hostname;
      if (hostname) out.push({ id: it.id, hostname });
    }
    const next = env.result_info?.cursors?.after || undefined;
    if (next) {
      // Never truncate silently: a partial list would yield a wrong diff.
      if (seen.has(next)) throw new Error('Cloudflare list pagination did not advance');
      seen.add(next);
    }
    cursor = next;
  } while (cursor);
  return out;
}

export async function waitForBulkOperation(
  token: string,
  accountId: string,
  operationId: string,
  opts: WaitOpts = {}
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const pollMs = opts.pollMs ?? 2_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const env = await cfRequest<{ id: string; status: string; error?: string }>(
      token,
      `${listsPath(accountId)}/bulk_operations/${encodeURIComponent(operationId)}`
    );
    const { status, error } = env.result;
    if (status === 'completed') return;
    if (status === 'failed') throw new Error(`Cloudflare bulk operation failed: ${error ?? 'unknown error'}`);
    if (Date.now() >= deadline) throw new Error(`Cloudflare bulk operation timed out after ${timeoutMs}ms`);
    await sleep(pollMs);
  }
}

export async function deleteListItems(token: string, accountId: string, listId: string, ids: string[], opts?: WaitOpts): Promise<void> {
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const env = await cfRequest<{ operation_id: string }>(token, itemsPath(accountId, listId), {
      method: 'DELETE',
      body: { items: batch.map((id) => ({ id })) },
    });
    await waitForBulkOperation(token, accountId, env.result.operation_id, opts);
  }
}

export async function addListItems(token: string, accountId: string, listId: string, hostnames: string[], opts?: WaitOpts): Promise<void> {
  for (let i = 0; i < hostnames.length; i += BATCH_SIZE) {
    const batch = hostnames.slice(i, i + BATCH_SIZE);
    const env = await cfRequest<{ operation_id: string }>(token, itemsPath(accountId, listId), {
      method: 'POST',
      body: batch.map((h) => ({ hostname: { url_hostname: h } })),
    });
    await waitForBulkOperation(token, accountId, env.result.operation_id, opts);
  }
}

export async function verifyListsAccess(token: string, accountId: string): Promise<{ lists: number }> {
  await verifyToken({ apiToken: token }, accountId);
  return { lists: (await listHostnameLists(token, accountId)).length };
}
