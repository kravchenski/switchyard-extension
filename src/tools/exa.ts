import { ToolError } from './registry.ts';
import { PUBLIC_ONLY, type PublicRequestInit } from './http.ts';

export const EXA_MCP_URL = 'https://mcp.exa.ai/mcp';
const MAX_SNIPPET = 600;
const PAGING_NOTE = /\n*\[Showing characters \d+ to \d+\.[^\]]*\]\s*$/;

export interface ExaResult {
    title: string;
    url: string;
    site: string;
    published?: string;
    snippet: string;
}

export interface ExaOptions {
    fetch: (input: RequestInfo | URL, init?: PublicRequestInit) => Promise<Response>;
    apiKey?: string;
    signal?: AbortSignal;
}

interface RpcMessage {
    result?: { isError?: boolean; content?: { type: string; text?: string }[] };
    error?: { message?: string };
}

function readMessage(body: string): RpcMessage {
    const trimmed = body.trim();
    if (trimmed.startsWith('{')) return JSON.parse(trimmed) as RpcMessage;
    const events = trimmed.split(/\n\n+/).map(event => event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')).filter(Boolean);
    const last = events.at(-1);
    if (!last) throw new ToolError('Exa sent an empty answer');
    return JSON.parse(last) as RpcMessage;
}

export async function callExa(tool: string, args: Record<string, unknown>, options: ExaOptions) {
    const response = await options.fetch(EXA_MCP_URL, {
        ...PUBLIC_ONLY,
        method: 'POST',
        credentials: 'omit',
        headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            ...(options.apiKey ? { 'x-api-key': options.apiKey } : {}),
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
        signal: options.signal,
    });
    if (response.status === 429) throw new ToolError('Exa free limit reached; add an Exa API key in Switchyard settings for more searches');
    if (!response.ok) throw new ToolError(`Exa answered HTTP ${response.status}`);
    const message = readMessage(await response.text());
    if (message.error) throw new ToolError(message.error.message ?? 'Exa reported an error');
    const text = (message.result?.content ?? []).filter(part => part.type === 'text').map(part => part.text ?? '').join('\n');
    if (message.result?.isError) throw new ToolError(text || 'Exa reported an error');
    return text;
}

const RESULT_SEPARATOR = '\n\n---\n\n';
const RESULT_HEADER = /^Title: (.*)\nURL: (.*)\nPublished: (.*)\nAuthor: .*(?:\n|$)/;

function known(value: string | undefined) {
    const trimmed = value?.trim();
    return trimmed && trimmed !== 'N/A' ? trimmed : undefined;
}

function webUrl(value: string | undefined) {
    try {
        const url = value ? new URL(value) : undefined;
        return url && /^https?:$/.test(url.protocol) ? url : undefined;
    } catch {
        return undefined;
    }
}

function snippetOf(block: string) {
    const start = block.indexOf('\nHighlights:');
    const raw = start === -1 ? '' : block.slice(start + '\nHighlights:'.length);
    const text = raw.replace(/^#+\s*/gm, '').replace(/^\.\.\.$/gm, '').replace(/\s+/g, ' ').trim();
    return text.length > MAX_SNIPPET ? `${text.slice(0, MAX_SNIPPET)}…` : text;
}

export function parseExaResults(text: string): ExaResult[] {
    const results: ExaResult[] = [];
    for (const block of text.split(RESULT_SEPARATOR)) {
        const header = RESULT_HEADER.exec(block);
        const title = known(header?.[1]);
        const url = webUrl(known(header?.[2]));
        if (!url || !title) continue;
        const published = known(header?.[3])?.slice(0, 10);
        results.push({ title, url: url.href, site: url.hostname.replace(/^www\./, ''), ...(published ? { published } : {}), snippet: snippetOf(block) });
    }
    return results;
}

export function parseExaPage(text: string) {
    const lines = text.replace(PAGING_NOTE, '').split('\n');
    const title = lines[0]?.startsWith('# ') ? lines.shift()!.slice(2).trim() : '';
    if (lines[0]?.startsWith('URL: ')) lines.shift();
    return { title, text: lines.join('\n').trim() };
}
