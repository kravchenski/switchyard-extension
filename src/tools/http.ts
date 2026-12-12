import { ToolError } from './registry.ts';

export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const STOPPED = 'Stopped by the user';
export const HTML_ACCEPT = 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5';

export type PublicRequestInit = RequestInit & { targetAddressSpace?: 'public' };
export const PUBLIC_ONLY: PublicRequestInit = { targetAddressSpace: 'public' };

type RequestMaker = new (url: string, init: PublicRequestInit) => object;

export function checksAddressSpace(RequestType: RequestMaker) {
    try {
        const request = new RequestType('https://example.com/', PUBLIC_ONLY);
        return 'targetAddressSpace' in request && request.targetAddressSpace === 'public';
    } catch {
        return false;
    }
}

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

const SPECIAL_IPV4: [number, number, number, number, number][] = [
    [0, 0, 0, 0, 8], [10, 0, 0, 0, 8], [100, 64, 0, 0, 10], [127, 0, 0, 0, 8], [169, 254, 0, 0, 16], [172, 16, 0, 0, 12],
    [192, 0, 0, 0, 24], [192, 0, 2, 0, 24], [192, 168, 0, 0, 16], [198, 18, 0, 0, 15], [198, 51, 100, 0, 24], [203, 0, 113, 0, 24],
    [224, 0, 0, 0, 4], [240, 0, 0, 0, 4],
];

function ipv4Number([a = 0, b = 0, c = 0, d = 0]: number[]) {
    return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function privateIpv4(parts: number[]) {
    const address = ipv4Number(parts);
    return SPECIAL_IPV4.some(([a, b, c, d, bits]) => (address ^ ipv4Number([a, b, c, d])) >>> (32 - bits) === 0);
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

function embeddedIpv4(bytes: number[], prefixBits: number) {
    return bytes.filter((_, index) => index >= prefixBits / 8 && index !== 8).slice(0, 4);
}

function startsWith(groups: number[], prefix: number[]) {
    return prefix.every((group, index) => groups[index] === group);
}

function privateIpv6(groups: number[]) {
    const bytes = groups.flatMap(group => [group >> 8, group & 0xff]);
    if (startsWith(groups, [0, 0, 0, 0, 0, 0xffff])) return privateIpv4(bytes.slice(12));
    if (startsWith(groups, [0x64, 0xff9b, 0, 0, 0, 0])) return privateIpv4(bytes.slice(12));
    if (startsWith(groups, [0x64, 0xff9b, 1])) return [48, 56, 64, 96].some(bits => privateIpv4(embeddedIpv4(bytes, bits)));
    if (groups[0] === 0x2002) return privateIpv4(bytes.slice(2, 6));
    if (startsWith(groups, [0x2001, 0xdb8])) return true;
    return (groups[0]! & 0xe000) !== 0x2000;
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
