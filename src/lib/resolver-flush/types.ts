export type FlushTargetKind = 'unbound' | 'http';
export type HttpMethod = 'GET' | 'POST' | 'DELETE';
export interface UnboundConfig { host: string; port: number; serverCert: string }
export interface UnboundSecrets { clientCert: string; clientKey: string }
export interface HttpConfig { urlTemplate: string; method: HttpMethod; username?: string; caCert?: string }
export interface HttpSecrets { password?: string }
/** message: 'ok' or an error text, never containing a secret. */
export interface FlushResult { ok: boolean; message: string }
export const UNBOUND_FLUSH_TIMEOUT_MS = 5000;
/** HTTP services may flush several DNS servers in turn: over 10 s has been observed. */
export const HTTP_FLUSH_TIMEOUT_MS = 30000;
