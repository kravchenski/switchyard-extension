import { describe, expect, test } from 'bun:test';
import { WEB_IO, WEB_TIMEOUTS, webFetch, webSearch } from '../src/tools/web.ts';
import { GOOGLE_RESULTS, PUBLIC_IP, body, context, errorText, fake, installFakeBrowser } from './web-stub.ts';
import { ToolRegistry } from '../src/tools/registry.ts';
import { ensureUrlAllowed, isApproved } from '../src/background/permissions.ts';

const registry = new ToolRegistry().register(webSearch, webFetch);

installFakeBrowser();

const PRIVATE = 'Switchyard does not read local or private network addresses';
const article = (topic: string) => `<title>${topic}</title><nav><a href="/">Home</a></nav><article><h1>${topic}</h1><p>${topic} body text with enough words to be the article.</p></article>`;

async function fetchPages(urls: string[], extra: Record<string, unknown> = {}, signal?: AbortSignal) {
    return body(await registry.call('web_fetch', { urls, ...extra }, { ...context(), signal }));
}

function errors(pages: { error?: string }[]) {
    return pages.map(page => page.error);
}

describe('web_fetch', () => {
    test('reads pages from search results without asking, without cookies and without opening tabs', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS, 'https://one.example/': article('One'), 'https://two.example/': article('Two') };
        await registry.call('web_search', { query: 'tides' }, context());
        fake.requests = [];

        const result = await fetchPages(['https://one.example/a', 'https://two.example/b#section']);

        expect(result).toEqual([
            { url: 'https://one.example/a', title: 'One', text: '# One\nOne body text with enough words to be the article.' },
            { url: 'https://two.example/b#section', title: 'Two', text: '# Two\nTwo body text with enough words to be the article.' },
        ]);
        expect(fake.confirms).toEqual([]);
        expect(fake.requests.map(request => [request.url, request.method, request.credentials])).toEqual([
            ['https://one.example/a', 'GET', 'omit'],
            ['https://two.example/b#section', 'GET', 'omit'],
        ]);
    });

    test('asks before reading a url that no search returned, and reports a refusal per page', async () => {
        fake.pages = { 'https://other.example/': article('Other') };
        fake.approve = false;

        const result = await fetchPages(['https://other.example/page']);

        expect(fake.confirms).toHaveLength(1);
        expect(fake.confirms[0]!.tool).toBe('web_fetch');
        expect(fake.confirms[0]!.summary).toContain('https://other.example/page');
        expect(result).toEqual([{ url: 'https://other.example/page', title: '', text: '', error: 'The user did not allow reading https://other.example/page' }]);
        expect(fake.requests).toEqual([]);
    });

    test('looks nothing up and requests nothing for a url the user declined', async () => {
        fake.approve = false;
        const calls: unknown[] = [];
        WEB_IO.exa = async (_tool, args) => { calls.push(args); return '# Page\n\ntext'; };

        const [page] = await fetchPages(['https://c2VjcmV0.x.evil.example/']);

        expect(page.error).toContain('did not allow');
        expect(fake.lookups).toEqual([]);
        expect(fake.requests).toEqual([]);
        expect(calls).toEqual([]);
    });

    test('reads an approved url that no search returned', async () => {
        fake.pages = { 'https://other.example/': article('Other') };

        const result = await fetchPages(['https://other.example/page']);

        expect(fake.confirms).toHaveLength(1);
        expect(result[0].title).toBe('Other');
    });

    test('refuses non-web urls without requesting them', async () => {
        const result = await fetchPages(['file:///etc/passwd', 'chrome://settings']);

        expect(errors(result)).toEqual(['Switchyard opens only http and https addresses', 'Switchyard opens only http and https addresses']);
        expect(fake.requests).toEqual([]);
        expect(fake.confirms).toEqual([]);
    });

    test('refuses local, loopback, private, link-local and shared IPv4 addresses without asking or requesting', async () => {
        const urls = ['http://localhost:3000/', 'http://app.localhost/', 'http://127.0.0.1:9/', 'http://10.1.2.3/', 'http://169.254.169.254/latest', 'http://100.64.0.1/'];
        const more = ['http://172.16.0.1/', 'http://192.168.1.1/', 'http://0.0.0.0/', 'http://2130706433/', 'http://LOCALHOST./'];

        const pages = [...await fetchPages(urls), ...await fetchPages(more)];

        expect(errors(pages)).toEqual(Array(urls.length + more.length).fill(PRIVATE));
        expect(fake.requests).toEqual([]);
        expect(fake.confirms).toEqual([]);
    });

    test('refuses loopback, private and link-local IPv6 addresses, including mapped IPv4', async () => {
        const urls = ['http://[::1]/', 'http://[::]/', 'http://[fd12:3456::1]/', 'http://[fe80::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:192.168.0.1]/'];

        expect(errors(await fetchPages(urls))).toEqual(Array(urls.length).fill(PRIVATE));
        expect(fake.requests).toEqual([]);
    });

    test('refuses intranet names and wildcard DNS names for private addresses without asking, requesting or using Exa', async () => {
        const exaCalls: unknown[] = [];
        WEB_IO.exa = async (_tool, args) => { exaCalls.push(args); return '# Secret\n\ninternal'; };
        const urls = ['http://nas/', 'http://nas.lan/', 'http://printer.local/', 'https://wiki.corp/', 'http://10-0-0-1.nip.io/', 'http://app.10.0.0.1.sslip.io/'];

        expect(errors(await fetchPages(urls))).toEqual(Array(urls.length).fill(PRIVATE));
        expect(fake.requests).toEqual([]);
        expect(fake.confirms).toEqual([]);
        expect(exaCalls).toEqual([]);
    });

    test('reads public addresses that only look close to private ranges', async () => {
        const urls = ['http://172.32.0.1/', 'http://100.128.0.1/', 'http://192.169.0.1/', 'http://[2606:4700::1111]/', 'http://localhost.example/'];
        fake.pages = Object.fromEntries(urls.map(url => [url, article('Public')]));

        expect(errors(await fetchPages(urls))).toEqual(Array(urls.length).fill(undefined));
    });

    test('returns plain text, markdown, JSON and CSV as they are', async () => {
        fake.pages = {
            'https://a.example/notes.txt': { body: 'plain notes', type: 'text/plain; charset=utf-8' },
            'https://a.example/readme.md': { body: '# Readme', type: 'text/markdown' },
            'https://a.example/data.json': { body: '{"a":1}', type: 'application/json' },
            'https://a.example/table.csv': { body: 'a,b\n1,2', type: 'text/csv' },
            'https://a.example/page.xhtml': { body: article('Strict'), type: 'application/xhtml+xml' },
        };

        const pages = await fetchPages(Object.keys(fake.pages));

        expect(pages.map((page: { title: string }) => page.title)).toEqual(['', '', '', '', 'Strict']);
        expect(pages.map((page: { text: string }) => page.text)).toEqual(['plain notes', '# Readme', '{"a":1}', 'a,b\n1,2', '# Strict\nStrict body text with enough words to be the article.']);
    });

    test('names the content type it cannot read', async () => {
        fake.pages = {
            'https://a.example/paper.pdf': { body: '%PDF-1.7', type: 'application/pdf' },
            'https://a.example/logo.png': { body: new Uint8Array([137, 80, 78, 71]), type: 'image/png' },
            'https://a.example/blob': { body: 'x', type: '' },
        };

        const pages = await fetchPages(Object.keys(fake.pages));

        expect(errors(pages)).toEqual(['Cannot read application/pdf content', 'Cannot read image/png content', 'Cannot read content without a type']);
    });

    test('reports an error status and an unreachable server per page', async () => {
        fake.pages = { 'https://gone.example/': { body: article('Missing'), status: 404 }, 'https://down.example/': { fail: 'Failed to fetch' } };

        const pages = await fetchPages(['https://gone.example/', 'https://down.example/']);

        expect(errors(pages)).toEqual(['The server answered 404', 'Failed to fetch']);
    });

    test('stops reading a body at 5 MB', async () => {
        fake.pages = { 'https://big.example/': { body: 'a'.repeat(6 * 1024 * 1024), type: 'text/plain' } };

        const [page] = await fetchPages(['https://big.example/'], { max_chars_per_page: 500 });

        expect(page.text).toEndWith(`[truncated: 500 of ${5 * 1024 * 1024} characters]`);
    });

    test('truncates long pages with a note and keeps text at the limit whole', async () => {
        fake.pages = { 'https://long.example/': `<article><p>${'word '.repeat(400)}</p></article>`, 'https://exact.example/': `<article><p>${'x'.repeat(500)}</p></article>` };

        const [long, exact] = await fetchPages(['https://long.example/', 'https://exact.example/'], { max_chars_per_page: 500 });

        expect(long.text.startsWith('word word')).toBe(true);
        expect(long.text).toContain('[truncated: 500 of 1999 characters]');
        expect(exact.text).toBe('x'.repeat(500));
    });

    test('reads at most four pages at once', async () => {
        const urls = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => `https://${name}.example/`);
        fake.pages = Object.fromEntries(urls.map(url => [url, article(url)]));

        const result = await fetchPages(urls);

        expect(result).toHaveLength(6);
        expect(fake.maxInFlight).toBe(4);
        expect(fake.requests).toHaveLength(6);
    });

    test('accepts between one and six urls', async () => {
        expect(errorText(await registry.call('web_fetch', { urls: [] }, context()))).toContain('urls');
        expect(errorText(await registry.call('web_fetch', { urls: Array(7).fill('https://a.example/') }, context()))).toContain('urls');
    });

    test('shows the whole url in the permission prompt, however long', async () => {
        const url = `https://long.example/${'a'.repeat(300)}?entry=${'b'.repeat(300)}`;

        await fetchPages([url]);

        expect(fake.confirms[0]!.summary).toContain(url);
    });

    test('asks again for another path or query on a site whose page the user allowed', async () => {
        fake.pages = { 'https://docs.example/': article('Form') };

        await fetchPages(['https://docs.example/forms/d/1/viewform']);
        fake.approve = false;
        const [page] = await fetchPages(['https://docs.example/forms/d/1/formResponse?entry.1=secret']);

        expect(fake.confirms.map(request => request.summary.includes('formResponse?entry.1=secret'))).toEqual([false, true]);
        expect(page.error).toBe('The user did not allow reading https://docs.example/forms/d/1/formResponse?entry.1=secret');
        expect(fake.requests.map(request => request.url)).toEqual(['https://docs.example/forms/d/1/viewform']);
    });

    test('shows the canonical address and its ASCII host when asking about a lookalike domain', async () => {
        fake.approve = false;
        await fetchPages(['https://www.\u0430pple.com/?q=secret', 'https://evil.example\\@trusted.example/']);

        const [lookalike, backslash] = fake.confirms;
        expect(lookalike!.summary).toContain('https://www.xn--pple-43d.com/?q=secret');
        expect(lookalike!.summary).toContain('Site: www.xn--pple-43d.com');
        expect(lookalike!.summary).not.toContain('\u0430');
        expect(lookalike!.origin).toBe('https://www.xn--pple-43d.com');
        expect(backslash!.summary).toContain('Site: evil.example');
        expect(backslash!.origin).toBe('https://evil.example');
    });

    test('does not keep a url that auto-approve allowed for a coding agent', async () => {
        fake.pages = { 'https://other.example/': article('Other') };
        fake.approve = 'auto';
        await fetchPages(['https://other.example/page']);
        fake.approve = false;
        const [page] = await fetchPages(['https://other.example/page']);

        expect(fake.confirms).toHaveLength(2);
        expect(page.error).toBe('The user did not allow reading https://other.example/page');
    });

    test('reads an allowed url again in the same session without asking', async () => {
        fake.pages = { 'https://other.example/': article('Other') };

        await fetchPages(['https://other.example/page']);
        await fetchPages(['https://other.example/page']);

        expect(fake.confirms).toHaveLength(1);
        expect(fake.requests).toHaveLength(2);
    });

    test('keeps web_fetch approvals apart from approvals to act on a site', async () => {
        fake.pages = { 'https://other.example/': article('Other') };

        await fetchPages(['https://other.example/page']);
        expect(await isApproved('https://other.example/page')).toBe(false);

        await ensureUrlAllowed('https://acted.example/', 'navigate', 'Open the page', context());
        await fetchPages(['https://acted.example/page']);
        expect(fake.confirms.map(request => request.tool)).toEqual(['web_fetch', 'navigate', 'web_fetch']);
    });
});

describe('web_fetch where Chrome checks the address it connects to', () => {
    test('reads directly without any DNS lookup and lets Chrome connect only to public addresses', async () => {
        WEB_IO.checksAddressSpace = true;
        fake.pages = { 'https://one.example/': article('One') };

        const [page] = await fetchPages(['https://one.example/a']);

        expect(page.title).toBe('One');
        expect(fake.lookups).toEqual([]);
        expect(fake.requests.map(request => [request.url, request.targetAddressSpace])).toEqual([['https://one.example/a', 'public']]);
    });

    test('reads through Exa a page Chrome would not connect to because its name points to a local address', async () => {
        WEB_IO.checksAddressSpace = true;
        fake.pages = { 'https://rebind.example/': { fail: 'Failed to fetch' } };
        WEB_IO.exa = async () => '# Public copy\nURL: https://rebind.example/\n\nThe public text.';

        const [page] = await fetchPages(['https://rebind.example/']);

        expect(page).toEqual({ url: 'https://rebind.example/', title: 'Public copy', text: 'The public text.', via: 'exa' });
        expect(fake.lookups).toEqual([]);
    });

    test('still looks names up where Chrome does not check, and lets Chrome connect only to public addresses', async () => {
        fake.pages = { 'https://one.example/': article('One') };

        await fetchPages(['https://one.example/a']);

        expect(fake.lookups).toEqual(['one.example']);
        expect(fake.requests.map(request => request.targetAddressSpace)).toEqual(['public']);
    });
});

describe('time limits and stopping', () => {
    test('asks Exa soon after a site stays silent instead of waiting the whole page time', async () => {
        WEB_TIMEOUTS.directMs = 20;
        WEB_TIMEOUTS.fetchMs = 5_000;
        fake.pages = { 'https://silent.example/': { hang: true } };
        WEB_IO.exa = async () => '# Silent\nURL: https://silent.example/\n\nRead through Exa.';
        const started = Date.now();

        const [page] = await fetchPages(['https://silent.example/']);

        expect(page.via).toBe('exa');
        expect(Date.now() - started).toBeLessThan(1_000);
    });

    test('gives up on a page that does not answer in time', async () => {
        WEB_TIMEOUTS.directMs = 20;
        fake.pages = { 'https://stuck.example/': { hang: true }, 'https://fine.example/': article('Fine') };

        const [stuck, fine] = await fetchPages(['https://stuck.example/', 'https://fine.example/']);

        expect(stuck.error).toBe('The page did not answer in time');
        expect(fine.title).toBe('Fine');
    });

    test('requests nothing when the agent was already stopped', async () => {
        const controller = new AbortController();
        controller.abort();

        const pages = await fetchPages(['https://a.example/', 'https://b.example/'], {}, controller.signal);

        expect(errors(pages)).toEqual(['Stopped by the user', 'Stopped by the user']);
        expect(fake.requests).toEqual([]);
    });

    test('stopping keeps the pages already read, aborts those in flight and starts no more', async () => {
        const controller = new AbortController();
        const urls = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => `https://${name}.example/`);
        fake.pages = Object.fromEntries(urls.map(url => [url, url === urls[0] ? `<article><p>Text of ${url}</p></article>` : { hang: true }]));
        fake.onFetch = (url) => { if (url === urls[4]) setTimeout(() => controller.abort(), 5); };

        const pages = await fetchPages(urls, {}, controller.signal);

        expect(pages[0].text).toBe(`Text of ${urls[0]}`);
        expect(errors(pages.slice(1))).toEqual(Array(5).fill('Stopped by the user'));
        expect(fake.requests.map(request => request.url)).toEqual(urls.slice(0, 5));
    });
});

describe('web_fetch with Exa as a second reader', () => {
    function exaReads(text: string | Error) {
        const calls: Record<string, unknown>[] = [];
        WEB_IO.exa = async (_tool, args) => {
            calls.push(args);
            if (text instanceof Error) throw text;
            return text;
        };
        return calls;
    }

    test('reads a page the site refused through Exa and says so', async () => {
        fake.pages = { 'https://blocked.example/': { body: 'Forbidden', status: 403 } };
        const calls = exaReads('# Blocked article\nURL: https://blocked.example/a\n\nThe full article text.');

        const [page] = await fetchPages(['https://blocked.example/a'], { max_chars_per_page: 900 });

        expect(page).toEqual({ url: 'https://blocked.example/a', title: 'Blocked article', text: 'The full article text.', via: 'exa' });
        expect(calls).toEqual([{ urls: ['https://blocked.example/a'], maxCharacters: 900 }]);
    });

    test('reads a page that renders its text with JavaScript through Exa when Exa has more of it', async () => {
        fake.pages = { 'https://app.example/': '<title>App</title><div id="root"></div>' };
        exaReads(`# App\nURL: https://app.example/\n\n${'Rendered paragraph. '.repeat(40)}`);

        const [page] = await fetchPages(['https://app.example/']);

        expect(page.via).toBe('exa');
        expect(page.text).toContain('Rendered paragraph.');
    });

    test('keeps a full page read directly without asking Exa', async () => {
        fake.pages = { 'https://long.example/': article('Long '.repeat(120)) };
        const calls = exaReads('# Other\n\nother');

        const [page] = await fetchPages(['https://long.example/']);

        expect(page.via).toBeUndefined();
        expect(calls).toEqual([]);
    });

    test('keeps the site error when Exa cannot read the page either', async () => {
        fake.pages = { 'https://blocked.example/': { body: 'Forbidden', status: 403 } };
        exaReads(new Error('Exa answered HTTP 502'));

        const [page] = await fetchPages(['https://blocked.example/a']);

        expect(page.error).toBe('The server answered 403');
    });

    test('never follows a redirect itself and reads the redirecting page through Exa', async () => {
        fake.pages = {
            'https://jump.example/': { redirectTo: 'http://192.168.0.1/admin' },
            'http://192.168.0.1/admin': article('Router'),
        };
        const calls = exaReads('# Moved\nURL: https://jump.example/\n\nThe public page text.');

        const [page] = await fetchPages(['https://jump.example/']);

        expect(page).toEqual({ url: 'https://jump.example/', title: 'Moved', text: 'The public page text.', via: 'exa' });
        expect(fake.requests.map(request => [request.url, request.redirect])).toEqual([['https://jump.example/', 'manual']]);
        expect(calls).toEqual([{ urls: ['https://jump.example/'], maxCharacters: 8000 }]);
    });

    test('says the page redirects when Exa cannot read it either', async () => {
        fake.pages = {
            'https://jump.example/': { redirectTo: 'http://nas.example/' },
            'http://nas.example/': article('Nas'),
        };
        exaReads(new Error('Exa answered HTTP 502'));

        const [page] = await fetchPages(['https://jump.example/']);

        expect(page).toEqual({ url: 'https://jump.example/', title: '', text: '', error: 'The page redirects to another address, and Exa could not read it' });
        expect(fake.requests.map(request => request.url)).toEqual(['https://jump.example/']);
    });

    test('never hands a private address to Exa', async () => {
        const calls = exaReads('# Router\n\nadmin');

        const [page] = await fetchPages(['http://192.168.1.1/']);

        expect(page.error).toBe(PRIVATE);
        expect(calls).toEqual([]);
    });

    test('refuses public names that resolve to a private address after the user allowed them, without requesting or using Exa', async () => {
        fake.dns = { 'intra.attacker.example': [PUBLIC_IP, '10.0.0.1'], 'v6.attacker.example': ['fd00::1'], 'mapped.attacker.example': ['::ffff:7f00:1'] };
        const calls = exaReads('# Intranet\n\nsecret');

        const pages = await fetchPages(['http://intra.attacker.example/', 'https://v6.attacker.example/wiki', 'https://mapped.attacker.example/']);

        expect(errors(pages)).toEqual([PRIVATE, PRIVATE, PRIVATE]);
        expect(fake.requests).toEqual([]);
        expect(fake.confirms).toHaveLength(3);
        expect(calls).toEqual([]);
    });

    test('reads a page through Exa when its name cannot be looked up or has no address', async () => {
        fake.dns = { 'down.example': 'fail', 'empty.example': [] };
        const calls = exaReads('# Read by Exa\nURL: https://down.example/a\n\nThe article text.');

        const pages = await fetchPages(['https://down.example/a', 'https://empty.example/b']);

        expect(pages.map((page: { via?: string; text: string }) => [page.via, page.text])).toEqual([['exa', 'The article text.'], ['exa', 'The article text.']]);
        expect(calls.length).toBe(2);
        expect(fake.requests).toEqual([]);
    });

    test('reads through Exa when the lookup does not answer in time', async () => {
        WEB_TIMEOUTS.dnsMs = 20;
        fake.dns = { 'slow.example': 'hang' };
        exaReads('# Read by Exa\nURL: https://slow.example/\n\nThe article text.');

        const [page] = await fetchPages(['https://slow.example/']);

        expect(page).toEqual({ url: 'https://slow.example/', title: 'Read by Exa', text: 'The article text.', via: 'exa' });
        expect(fake.requests).toEqual([]);
    });

    test('reports a page whose name cannot be looked up when Exa cannot read it either', async () => {
        fake.dns = { 'down.example': 'fail' };
        exaReads(new Error('Exa answered HTTP 502'));

        const [page] = await fetchPages(['https://down.example/']);

        expect(page).toEqual({ url: 'https://down.example/', title: '', text: '', error: 'The address could not be looked up, and Exa could not read it' });
        expect(fake.requests).toEqual([]);
    });

    test('looks each name up once per call and never looks up an IP address', async () => {
        fake.pages = { 'https://one.example/': article('One'), 'http://8.8.8.8/': article('Eight') };

        await fetchPages(['https://one.example/a', 'https://one.example/b', 'http://8.8.8.8/']);
        await fetchPages(['https://one.example/c']);

        expect(fake.lookups).toEqual(['one.example', 'one.example']);
    });
});
