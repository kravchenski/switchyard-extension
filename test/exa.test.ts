import { expect, test } from 'bun:test';
import { callExa, EXA_MCP_URL, parseExaPage, parseExaResults } from '../src/tools/exa.ts';

const SEARCH_TEXT = [
    'Title: Blog | Bun',
    'URL: https://bun.com/blog',
    'Published: 2026-11-19T00:00:00.000Z',
    'Author: N/A',
    'Highlights:',
    '## Bun v1.4.5',
    '',
    'This is a security release.',
    '',
    '...',
    '',
    'Title: Bun — A fast all-in-one JavaScript runtime',
    'URL: https://www.bun.com/',
    'Published: N/A',
    'Author: Jarred',
    'Highlights:',
    'Bundle, install and run JavaScript.',
].join('\n');

function sse(result: unknown) {
    return `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`;
}

function recorder(response: Response) {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
        sent.push({ url: String(url), init: init ?? {} });
        return response;
    };
    return { sent, fetch };
}

test('reads Exa search text into results with title, url, site, date and a short snippet', () => {
    expect(parseExaResults(SEARCH_TEXT)).toEqual([
        { title: 'Blog | Bun', url: 'https://bun.com/blog', site: 'bun.com', published: '2026-11-19', snippet: 'Bun v1.4.5 This is a security release.' },
        { title: 'Bun — A fast all-in-one JavaScript runtime', url: 'https://www.bun.com/', site: 'bun.com', snippet: 'Bundle, install and run JavaScript.' },
    ]);
});

test('skips entries without an http url and caps long snippets', () => {
    const text = `Title: Bad\nURL: javascript:alert(1)\nHighlights:\nx\n\nTitle: Long\nURL: https://long.example/\nHighlights:\n${'word '.repeat(400)}`;
    const [result, ...rest] = parseExaResults(text);
    expect(rest).toEqual([]);
    expect(result!.url).toBe('https://long.example/');
    expect(result!.snippet.length).toBeLessThanOrEqual(601);
});

test('reads an Exa page into its title and text without the url line or the paging note', () => {
    const page = parseExaPage('# Blog | Bun\nURL: https://bun.com/blog\n\nBlog | Bun\n\n## Bun v1.4.5\n\n[Showing characters 0 to 497. Call web_fetch_exa with this URL and offset=497 to read more.]');
    expect(page).toEqual({ title: 'Blog | Bun', text: 'Blog | Bun\n\n## Bun v1.4.5' });
});

test('calls an Exa tool over MCP without cookies and reads the streamed answer', async () => {
    const { sent, fetch } = recorder(new Response(sse({ content: [{ type: 'text', text: 'hello' }] }), { headers: { 'content-type': 'text/event-stream' } }));

    const text = await callExa('web_search_exa', { query: 'bun' }, { fetch });

    expect(text).toBe('hello');
    expect(sent[0]!.url).toBe(EXA_MCP_URL);
    expect(sent[0]!.init.credentials).toBe('omit');
    expect(JSON.parse(String(sent[0]!.init.body))).toMatchObject({ method: 'tools/call', params: { name: 'web_search_exa', arguments: { query: 'bun' } } });
    expect(new Headers(sent[0]!.init.headers).get('x-api-key')).toBeNull();
});

test('sends the Exa key in a header, never in the url', async () => {
    const { sent, fetch } = recorder(new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }), { headers: { 'content-type': 'application/json' } }));

    await callExa('web_search_exa', { query: 'bun' }, { fetch, apiKey: 'secret-key' });

    expect(new Headers(sent[0]!.init.headers).get('x-api-key')).toBe('secret-key');
    expect(sent[0]!.url).not.toContain('secret-key');
});

test('names the free limit when Exa answers 429', async () => {
    const { fetch } = recorder(new Response('slow down', { status: 429 }));
    await expect(callExa('web_search_exa', { query: 'bun' }, { fetch })).rejects.toThrow(/Exa free limit/);
});

test('passes on an error Exa reports inside the answer', async () => {
    const { fetch } = recorder(new Response(sse({ isError: true, content: [{ type: 'text', text: 'bad query' }] })));
    await expect(callExa('web_search_exa', { query: '' }, { fetch })).rejects.toThrow('bad query');
});
