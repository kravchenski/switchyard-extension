import { isIpAddress, PUBLIC_ONLY, type PublicRequestInit } from './http.ts';

const DOH_URL = 'https://cloudflare-dns.com/dns-query';
const NOERROR = 0;
const NXDOMAIN = 3;

type Fetcher = (input: RequestInfo | URL, init?: PublicRequestInit) => Promise<Response>;

interface DohAnswer {
    Status?: number;
    Answer?: { data?: unknown }[];
}

async function query(host: string, type: 'A' | 'AAAA', fetcher: Fetcher, signal: AbortSignal | undefined) {
    const url = `${DOH_URL}?${new URLSearchParams({ name: host, type })}`;
    const response = await fetcher(url, { ...PUBLIC_ONLY, credentials: 'omit', headers: { accept: 'application/dns-json' }, signal });
    if (!response.ok) throw new Error(`The DNS lookup answered HTTP ${response.status}`);
    const answer = await response.json() as DohAnswer;
    if (answer.Status === NXDOMAIN) return [];
    if (answer.Status !== NOERROR) throw new Error('The DNS lookup failed');
    return (answer.Answer ?? []).map(record => record.data).filter((data): data is string => typeof data === 'string' && isIpAddress(data));
}

export async function resolveHost(host: string, fetcher: Fetcher, signal?: AbortSignal) {
    const [ipv4, ipv6] = await Promise.all([query(host, 'A', fetcher, signal), query(host, 'AAAA', fetcher, signal)]);
    return [...ipv4, ...ipv6];
}
