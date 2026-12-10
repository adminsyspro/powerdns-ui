import http from 'node:http';
import https from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { FLUSH_TIMEOUT_MS, type FlushResult, type HttpConfig, type HttpSecrets } from './types';

type RequestFn = typeof import('node:https').request;

export function buildFlushUrl(urlTemplate: string, zone: string): string {
  if (!urlTemplate.includes('{zone}')) throw new Error('URL template must contain {zone}');
  const url = urlTemplate.split('{zone}').join(encodeURIComponent(zone));
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('Invalid URL template'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL template must be http or https');
  }
  return url;
}

const MAX_BODY_BYTES = 1024;
const MAX_BODY_CHARS = 200;

function safeBody(raw: string, secrets: string[]): string {
  let text = raw.trim();
  for (const s of secrets) if (s) text = text.split(s).join('***');
  if (!text || text.length > MAX_BODY_CHARS || !/^[\x20-\x7e\r\n\t]+$/.test(text)) return '';
  return text.replace(/\s+/g, ' ');
}

export function httpFlush(
  cfg: HttpConfig,
  secrets: HttpSecrets,
  zone: string,
  opts: { timeoutMs?: number; request?: RequestFn } = {},
): Promise<FlushResult> {
  const timeoutMs = opts.timeoutMs ?? FLUSH_TIMEOUT_MS;
  return new Promise<FlushResult>((resolve) => {
    let done = false;
    const finish = (r: FlushResult) => { if (!done) { done = true; resolve(r); } };

    let url: string;
    let parsed: URL;
    try { url = buildFlushUrl(cfg.urlTemplate, zone); parsed = new URL(url); }
    catch (e) { return finish({ ok: false, message: (e as Error).message }); }

    const headers: Record<string, string> = {};
    let authB64 = '';
    if (cfg.username) {
      authB64 = Buffer.from(`${cfg.username}:${secrets.password ?? ''}`).toString('base64');
      headers.Authorization = `Basic ${authB64}`;
    }
    const reqOpts: https.RequestOptions = { method: cfg.method ?? 'GET', headers };
    if (cfg.caCert) reqOpts.ca = cfg.caCert;

    const requestFn: RequestFn = opts.request ?? ((parsed.protocol === 'http:' ? http.request : https.request) as RequestFn);
    const hide = [secrets.password ?? '', authB64];

    let req: ClientRequest;
    try {
      req = requestFn(url, reqOpts, (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) {
          res.resume();
          return finish({ ok: true, message: 'ok' });
        }
        let body = '';
        let bytes = 0;
        const report = () => {
          const detail = safeBody(body, hide);
          const base = `HTTP ${status}${res.statusMessage ? ' ' + res.statusMessage : ''}`;
          finish({ ok: false, message: detail ? `${base}: ${detail}` : base });
        };
        res.on('data', (chunk: Buffer | string) => {
          if (bytes < MAX_BODY_BYTES) { body += chunk.toString(); bytes += chunk.length; }
        });
        res.on('end', report);
        res.on('close', report);
        res.on('error', report);
      });
    } catch (e) {
      return finish({ ok: false, message: (e as Error).message });
    }

    req.setTimeout(timeoutMs, () => {
      finish({ ok: false, message: `timeout after ${timeoutMs} ms` });
      req.destroy();
    });
    req.on('error', (e: Error) => finish({ ok: false, message: e.message || 'request failed' }));
    req.end();
  });
}
