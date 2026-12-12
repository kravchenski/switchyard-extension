import { ToolError } from './registry.ts';

export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const STOPPED = 'Stopped by the user';
export const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5';

function abortable<T>(promise: Promise<T>, signal: AbortSignal) {
    let abort: () => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
    });
    return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', abort));
}

export async function withDeadline<T>(ms: number, stop: AbortSignal | undefined, timeoutMessage: string, work: (signal: AbortSignal) => Promise<T>) {
    if (stop?.aborted) throw new ToolError(STOPPED);
    const timeout = AbortSignal.timeout(ms);
    const signal = stop ? AbortSignal.any([stop, timeout]) : timeout;
    try {
        return await abortable(Promise.resolve().then(() => work(signal)), signal);
    } catch (error) {
        if (stop?.aborted) throw new ToolError(STOPPED);
        if (timeout.aborted) throw new ToolError(timeoutMessage);
        throw error;
    }
}

function decoderFor(contentType: string | null, bytes: Uint8Array) {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
    const label = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
    try {
        return new TextDecoder(label ?? 'utf-8');
    } catch {
        return new TextDecoder('utf-8');
    }
}

export async function readText(response: Response, maxBytes = MAX_BODY_BYTES) {
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
        while (reader && size < maxBytes) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value.subarray(0, maxBytes - size));
            size += chunks[chunks.length - 1]!.byteLength;
        }
    } finally {
        void reader?.cancel().catch(() => undefined);
    }
    const bytes = new Uint8Array(size);
    chunks.reduce((offset, chunk) => (bytes.set(chunk, offset), offset + chunk.byteLength), 0);
    return decoderFor(response.headers.get('content-type'), bytes).decode(bytes);
}

export function mediaType(response: Response) {
    return (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
}

const PRIVATE_SUFFIXES = [
    'localhost', 'local', 'lan', 'home', 'home.arpa', 'internal', 'intranet', 'corp', 'private', 'localdomain', 'test', 'invalid', 'onion',
    'nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'vcap.me', 'traefik.me', 'localhost.direct',
];

function privateName(host: string) {
    const name = host.toLowerCase().replace(/\.$/, '');
    if (!name.includes('.') && !name.startsWith('[')) return true;
    return PRIVATE_SUFFIXES.some(suffix => name === suffix || name.endsWith(`.${suffix}`));
}

function privateIpv4([a, b]: number[]) {
    if (a === undefined || b === undefined) return false;
    return a === 0 || a === 10 || a === 127
        || (a === 169 && b === 254)
        || (a === 172 && b >= 16 && b <= 31)
        || (a === 192 && b === 168)
        || (a === 100 && b >= 64 && b <= 127);
}

function ipv4Parts(host: string) {
    const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    const parts = match?.slice(1).map(Number);
    return parts?.every(part => part <= 255) ? parts : undefined;
}

function withHexTail(address: string) {
    const dotted = /^(.*:)(\d+\.[\d.]*)$/.exec(address);
    if (!dotted) return address;
    const parts = ipv4Parts(dotted[2]!);
    if (!parts) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    return `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

function ipv6Groups(address: string) {
    const bare = address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
    if (!bare.includes(':') || !/^[0-9a-f:.]+$/i.test(bare)) return undefined;
    const text = withHexTail(bare);
    const halves = text?.split('::');
    if (!halves || halves.length > 2) return undefined;
    const groups = (part: string) => (part ? part.split(':') : []);
    const [left, right = []] = halves.map(groups);
    if (![...left!, ...right].every(group => /^[0-9a-f]{1,4}$/i.test(group))) return undefined;
    const filled = halves.length === 2 ? [...left!, ...Array<string>(8 - left!.length - right.length).fill('0'), ...right] : left!;
    return filled.length === 8 ? filled.map(group => parseInt(group, 16)) : undefined;
}

function privateIpv6(groups: number[]) {
    const [first = 0, , , , , sixth = 0, seventh = 0, last = 0] = groups;
    const zeroPrefix = (length: number) => groups.slice(0, length).every(group => group === 0);
    if (zeroPrefix(7) && last <= 1) return true;
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return true;
    return zeroPrefix(5) && sixth === 0xffff && privateIpv4([seventh >> 8, seventh & 0xff]);
}

export function isIpAddress(address: string) {
    return !!ipv4Parts(address) || !!ipv6Groups(address);
}

export function isPrivateIp(address: string) {
    const ipv4 = ipv4Parts(address);
    if (ipv4) return privateIpv4(ipv4);
    const ipv6 = ipv6Groups(address);
    return !!ipv6 && privateIpv6(ipv6);
}

export function isPrivateAddress(url: string) {
    const host = new URL(url).hostname;
    return privateName(host) || isPrivateIp(host);
}
