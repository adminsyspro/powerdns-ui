export interface ListRule { ips: string[]; subnet?: string; wwwApex: boolean }
export interface SearchRecord { name: string; type?: string; content: string; disabled: boolean }
/** Rejects on PDNS error. */
export type SearchFn = (q: string, max: number) => Promise<SearchRecord[]>;
