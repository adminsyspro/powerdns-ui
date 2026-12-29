import tls from 'node:tls';
import type { TLSSocket } from 'node:tls';
import { UNBOUND_FLUSH_TIMEOUT_MS, type FlushResult, type UnboundConfig, type UnboundSecrets } from './types';

export type UnboundCommandText = 'status' | `flush_zone ${string}`;

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 200;

/** Keep only a short printable single-line excerpt; never echo anything PEM-like. */
function safeLine(raw: string): string {
  const line = raw.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim();
  if (line.includes('-----')) return '';
  return line.length > MAX_MESSAGE_CHARS ? `${line.slice(0, MAX_MESSAGE_CHARS)}...` : line;
}

export function unboundCommand(
  cfg: UnboundConfig,
  secrets: UnboundSecrets,
  command: UnboundCommandText,
  opts: { timeoutMs?: number } = {},
): Promise<FlushResult> {
  if (command !== 'status' && !/^flush_zone [a-z0-9_/.-]{1,253}$/.test(command)) {
    return Promise.resolve({ ok: false, message: 'invalid command' });
  }
  const timeoutMs = opts.timeoutMs ?? UNBOUND_FLUSH_TIMEOUT_MS;
  return new Promise<FlushResult>((resolve) => {
    let done = false;
    let deadline: NodeJS.Timeout | undefined;
    let socket: TLSSocket | undefined;
    const finish = (r: FlushResult) => {
      if (done) return;
      done = true;
      if (deadline) clearTimeout(deadline);
      if (socket && !socket.destroyed) socket.destroy();
      resolve(r);
    };

    // Hard total deadline: also covers the connect and handshake phases,
    // which an idle socket timeout does not.
    deadline = setTimeout(() => finish({ ok: false, message: `timeout after ${timeoutMs} ms` }), timeoutMs);

    try {
      socket = tls.connect({
        host: cfg.host,
        port: cfg.port,
        ca: [cfg.serverCert], // pinned: the only trusted certificate
        cert: secrets.clientCert,
        key: secrets.clientKey,
        checkServerIdentity: () => undefined, // Unbound's certificate carries no usable hostname
        servername: undefined,
      });
    } catch {
      return finish({ ok: false, message: 'invalid TLS credentials' });
    }

    const chunks: Buffer[] = [];
    let size = 0;
    socket.on('secureConnect', () => {
      socket?.write(`UBCT1 ${command}\n`);
    });
    socket.on('data', (d: Buffer) => {
      size += d.length;
      if (size > MAX_RESPONSE_BYTES) return finish({ ok: false, message: 'response too large' });
      chunks.push(d);
    });
    socket.on('error', (e: NodeJS.ErrnoException) => {
      const code = e.code ? ` (${e.code})` : '';
      finish({ ok: false, message: `${safeLine(e.message) || 'connection error'}${code}` });
    });
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const rawFirst = (text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '');
      const first = safeLine(rawFirst);
      if (!text.trim()) return finish({ ok: false, message: 'connection closed without response' });
      if (/^error\b/i.test(rawFirst)) return finish({ ok: false, message: first || 'error' });
      if (command !== 'status' && !/^ok\b/.test(rawFirst)) {
        return finish({ ok: false, message: first || 'unexpected response' });
      }
      return finish({ ok: true, message: first || 'ok' });
    };
    socket.on('end', onEnd);
    socket.on('close', onEnd);
  });
}

export function unboundFlush(
  cfg: UnboundConfig, secrets: UnboundSecrets, zone: string, opts?: { timeoutMs?: number },
): Promise<FlushResult> {
  return unboundCommand(cfg, secrets, `flush_zone ${zone}`, opts);
}

export function unboundStatus(
  cfg: UnboundConfig, secrets: UnboundSecrets, opts?: { timeoutMs?: number },
): Promise<FlushResult> {
  return unboundCommand(cfg, secrets, 'status', opts);
}
