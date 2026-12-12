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
