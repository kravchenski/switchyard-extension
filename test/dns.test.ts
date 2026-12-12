import { describe, expect, test } from 'bun:test';
import { resolveHost } from '../src/tools/dns.ts';
import type { PublicRequestInit } from '../src/tools/http.ts';

interface Query {
    url: string;
    accept: string | null;
    credentials?: RequestCredentials;
    signal?: AbortSignal | null;
    targetAddressSpace?: string;
}

function dohServer(answers: Record<string, unknown>, status = 200) {
    const queries: Query[] = [];
    const fetcher = async (input: RequestInfo | URL, init: PublicRequestInit = {}) => {
        const url = String(input);
        queries.push({ url, accept: new Headers(init.headers).get('accept'), credentials: init.credentials, signal: init.signal, targetAddressSpace: init.targetAddressSpace });
        const type = new URL(url).searchParams.get('type') ?? '';
        return new Response(JSON.stringify(answers[type] ?? { Status: 0 }), { status });
    };
    return { queries, fetcher };
}

describe('DNS over HTTPS', () => {
    test('asks Cloudflare for A and AAAA records without cookies and returns every address', async () => {
        const server = dohServer({
            A: { Status: 0, Answer: [{ name: 'intra.example.com', type: 1, data: '93.184.215.14' }] },
            AAAA: { Status: 0, Answer: [{ name: 'intra.example.com', type: 28, data: '2606:2800:21f:cb07:6820:80da:af6b:8b2c' }] },
        });
        const signal = new AbortController().signal;

        const addresses = await resolveHost('intra.example.com', server.fetcher, signal);

        expect(addresses.sort()).toEqual(['2606:2800:21f:cb07:6820:80da:af6b:8b2c', '93.184.215.14']);
        expect(server.queries.map(query => query.url).sort()).toEqual([
            'https://cloudflare-dns.com/dns-query?name=intra.example.com&type=A',
            'https://cloudflare-dns.com/dns-query?name=intra.example.com&type=AAAA',
        ]);
        expect(server.queries.every(query => query.accept === 'application/dns-json' && query.credentials === 'omit' && query.signal === signal && query.targetAddressSpace === 'public')).toBe(true);
    });

    test('follows a CNAME chain to the addresses at its end and skips the names', async () => {
        const server = dohServer({
            A: { Status: 0, Answer: [
                { name: 'www.example.com', type: 5, data: 'edge.example.net.' },
                { name: 'edge.example.net', type: 1, data: '10.0.0.1' },
            ] },
        });

        expect(await resolveHost('www.example.com', server.fetcher)).toEqual(['10.0.0.1']);
    });

    test('returns no addresses for a name that does not exist', async () => {
        const server = dohServer({ A: { Status: 3 }, AAAA: { Status: 3 } });

        expect(await resolveHost('missing.example.com', server.fetcher)).toEqual([]);
    });

    test('fails when the resolver answers with an error status', async () => {
        const server = dohServer({}, 503);

        await expect(resolveHost('example.com', server.fetcher)).rejects.toThrow('The DNS lookup answered HTTP 503');
    });

    test('fails when the resolver could not answer the question', async () => {
        const server = dohServer({ A: { Status: 2 } });

        await expect(resolveHost('example.com', server.fetcher)).rejects.toThrow('The DNS lookup failed');
    });
});
