import { describe, expect, test } from 'bun:test';
import { webFetch, webSearch } from '../src/tools/web.ts';
import { GOOGLE_RESULTS, body, context, errorText, fake, installFakeBrowser } from './web-stub.ts';
import { ToolRegistry } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(webSearch, webFetch);

installFakeBrowser();

describe('web_fetch', () => {
    const article = (topic: string) => `<title>${topic}</title><nav><a href="/">Home</a></nav><article><h1>${topic}</h1><p>${topic} body text with enough words to be the article.</p></article>`;

    test('reads pages from search results without asking and closes the tabs it opened', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS, 'https://one.example/': article('One'), 'https://two.example/': article('Two') };
        await registry.call('web_search', { query: 'tides' }, context());
        fake.created = [];

        const result = body(await registry.call('web_fetch', { urls: ['https://one.example/a', 'https://two.example/b#section'] }, context()));

        expect(result).toEqual([
            { url: 'https://one.example/a', title: 'One', text: '# One\nOne body text with enough words to be the article.' },
            { url: 'https://two.example/b#section', title: 'Two', text: '# Two\nTwo body text with enough words to be the article.' },
        ]);
        expect(fake.confirms).toEqual([]);
        expect(fake.created.every(tab => tab.active === false)).toBe(true);
        expect(fake.removed).toEqual(expect.arrayContaining([101, 102]));
        expect(fake.tabs.has(101) || fake.tabs.has(102)).toBe(false);
        expect(fake.grouped).toEqual(expect.arrayContaining([101, 102]));
    });

    test('asks before opening a url that no search returned, and reports a refusal per page', async () => {
        fake.pages = { 'https://other.example/': article('Other') };
        fake.approve = false;

        const result = body(await registry.call('web_fetch', { urls: ['https://other.example/page'] }, context()));

        expect(fake.confirms).toHaveLength(1);
        expect(fake.confirms[0]!.tool).toBe('web_fetch');
        expect(fake.confirms[0]!.summary).toContain('Open https://other.example/page');
        expect(result).toEqual([{ url: 'https://other.example/page', title: '', text: '', error: 'The user did not allow acting on https://other.example' }]);
        expect(fake.created).toEqual([]);
    });

    test('opens an approved url that no search returned', async () => {
        fake.pages = { 'https://other.example/': article('Other') };

        const result = body(await registry.call('web_fetch', { urls: ['https://other.example/page'] }, context()));

        expect(fake.confirms).toHaveLength(1);
        expect(result[0].title).toBe('Other');
    });

    test('refuses non-web urls without opening them', async () => {
        const result = body(await registry.call('web_fetch', { urls: ['file:///etc/passwd', 'chrome://settings'] }, context()));

        expect(result.map((page: { error?: string }) => page.error)).toEqual([
            'Switchyard opens only http and https addresses',
            'Switchyard opens only http and https addresses',
        ]);
        expect(fake.created).toEqual([]);
        expect(fake.confirms).toEqual([]);
    });

    test('truncates long pages with a note', async () => {
        fake.pages = { 'https://long.example/': `<article><p>${'word '.repeat(400)}</p></article>` };

        const [page] = body(await registry.call('web_fetch', { urls: ['https://long.example/'], max_chars_per_page: 500 }, context()));

        expect(page.text.startsWith('word word')).toBe(true);
        expect(page.text).toContain('[truncated: 500 of 1999 characters]');
    });

    test('keeps at most four tabs open at once', async () => {
        const urls = ['a', 'b', 'c', 'd', 'e', 'f'].map(name => `https://${name}.example/`);
        fake.pages = Object.fromEntries(urls.map(url => [url, article(url)]));

        const result = body(await registry.call('web_fetch', { urls }, context()));

        expect(result).toHaveLength(6);
        expect(fake.openMax).toBe(4);
        expect(fake.created).toHaveLength(6);
        expect(fake.tabs.size).toBe(0);
    });

    test('accepts between one and six urls', async () => {
        expect(errorText(await registry.call('web_fetch', { urls: [] }, context()))).toContain('urls');
        expect(errorText(await registry.call('web_fetch', { urls: Array(7).fill('https://a.example/') }, context()))).toContain('urls');
    });
});

test('reports a page whose tab was closed while loading and still closes nothing twice', async () => {
    fake.closedWhileLoading = ['https://gone.example/'];

    const [page] = body(await registry.call('web_fetch', { urls: ['https://gone.example/'] }, context()));

    expect(page).toEqual({ url: 'https://gone.example/', title: '', text: '', error: 'The tab was closed before the page loaded' });
    expect(fake.tabs.size).toBe(0);
});

test('shortens very long urls in the permission prompt and keeps text at the limit whole', async () => {
    const url = `https://long.example/${'a'.repeat(300)}`;
    fake.pages = { 'https://long.example/': `<article><p>${'x'.repeat(500)}</p></article>` };

    const [page] = body(await registry.call('web_fetch', { urls: [url], max_chars_per_page: 500 }, context()));

    expect(fake.confirms[0]!.summary).toContain(`Open ${url.slice(0, 200)}… on https://long.example`);
    expect(page.text).toBe('x'.repeat(500));
});
