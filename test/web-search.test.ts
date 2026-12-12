import { describe, expect, test } from 'bun:test';
import { pageDocument } from '../src/content/page-tree.ts';
import { closeSearchTabOfGroup, WEB_TIMEOUTS, webSearch } from '../src/tools/web.ts';
import { BING_EMPTY, DUCK_CHALLENGE, GOOGLE_CONSENT, GOOGLE_RESULTS, GROUP, body, context, errorText, fake, installFakeBrowser } from './web-stub.ts';
import { ToolRegistry } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(webSearch);

installFakeBrowser();

describe('web_search', () => {
    test('searches Google in an inactive tab in the session group and returns organic results', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };

        const result = body(await registry.call('web_search', { query: 'tides', max_results: 2, site: 'example', recency: 'week' }, context()));

        expect(result).toEqual({
            engine: 'google',
            query: 'tides',
            results: [
                { title: 'First', url: 'https://one.example/a', snippet: 'One snippet', site: 'one.example' },
                { title: 'Second', url: 'https://two.example/b', snippet: 'Two snippet', site: 'two.example' },
            ],
        });
        expect(fake.created).toHaveLength(1);
        expect(fake.created[0]!.active).toBe(false);
        const url = new URL(fake.created[0]!.url!);
        expect(url.searchParams.get('q')).toBe('tides site:example');
        expect(url.searchParams.get('tbs')).toBe('qdr:w');
        expect(fake.grouped).toEqual([100]);
        expect(fake.injected).toEqual([pageDocument]);
        expect(fake.confirms).toEqual([]);
    });

    test('reuses the same search tab for the next search', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };

        await registry.call('web_search', { query: 'tides' }, context());
        const second = body(await registry.call('web_search', { query: 'currents' }, context()));

        expect(second.query).toBe('currents');
        expect(fake.created).toHaveLength(1);
        expect(fake.updated).toHaveLength(1);
        expect(fake.updated[0]!.tabId).toBe(100);
        expect(new URL(fake.updated[0]!.url!).searchParams.get('q')).toBe('currents');
    });

    test('falls through a consent page and a challenge without interacting and says which engine answered', async () => {
        fake.pages = {
            'https://www.google.com/search': GOOGLE_CONSENT,
            'https://html.duckduckgo.com/html/': DUCK_CHALLENGE,
            'https://www.bing.com/search': '<ol id="b_results"><li class="b_algo"><h2><a href="https://bing.example/r">Bing result</a></h2><p>Bing snippet</p></li></ol>',
        };

        const result = body(await registry.call('web_search', { query: 'tides' }, context()));

        expect(result.engine).toBe('bing');
        expect(result.skipped).toEqual([
            { engine: 'google', reason: 'consent page' },
            { engine: 'duckduckgo', reason: 'captcha or unusual traffic page' },
        ]);
        expect(result.results).toEqual([{ title: 'Bing result', url: 'https://bing.example/r', snippet: 'Bing snippet', site: 'bing.example' }]);
        expect(fake.injected.every(func => func === pageDocument)).toBe(true);
        expect(fake.created).toHaveLength(1);
    });

    test('rests an engine that showed a captcha and goes straight to the next one on the following search', async () => {
        fake.pages = {
            'https://www.google.com/search': GOOGLE_CONSENT,
            'https://html.duckduckgo.com/html/': DUCK_CHALLENGE,
            'https://www.bing.com/search': '<ol id="b_results"><li class="b_algo"><h2><a href="https://bing.example/r">Bing result</a></h2><p>Bing snippet</p></li></ol>',
        };
        await registry.call('web_search', { query: 'tides' }, context());
        const visited = () => [...fake.created, ...fake.updated].map(entry => new URL(entry.url!).hostname);
        const before = visited().length;

        const result = body(await registry.call('web_search', { query: 'currents' }, context()));

        expect(result.engine).toBe('bing');
        expect(visited().slice(before)).toEqual(['www.google.com', 'www.bing.com']);
        expect(result.skipped).toEqual([
            { engine: 'google', reason: 'consent page' },
            { engine: 'duckduckgo', reason: 'resting after a captcha' },
        ]);
    });

    test('fails with every engine named when none answered', async () => {
        fake.pages = {
            'https://www.google.com/search': GOOGLE_CONSENT,
            'https://html.duckduckgo.com/html/': DUCK_CHALLENGE,
            'https://www.bing.com/search': BING_EMPTY,
        };

        const message = errorText(await registry.call('web_search', { query: 'tides' }, context()));

        expect(message).toContain('google: consent page');
        expect(message).toContain('duckduckgo: captcha or unusual traffic page');
        expect(message).toContain('bing: no results');
    });

    test('rejects an empty query and out-of-range counts before opening anything', async () => {
        expect(errorText(await registry.call('web_search', { query: '  ' }, context()))).toContain('query');
        expect(errorText(await registry.call('web_search', { query: 'x', max_results: 50 }, context()))).toContain('max_results');
        expect(fake.created).toEqual([]);
    });

    test('opens a new search tab when the old one was closed', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };
        await registry.call('web_search', { query: 'tides' }, context());
        await chrome.tabs.remove(100);

        await registry.call('web_search', { query: 'currents' }, context());

        expect(fake.created).toHaveLength(2);
    });

    test('closes the search tab when its session group goes away', async () => {
        fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };
        await registry.call('web_search', { query: 'tides' }, context());

        await closeSearchTabOfGroup(GROUP + 1);
        expect(fake.removed).toEqual([]);
        await closeSearchTabOfGroup(GROUP);
        expect(fake.removed).toEqual([100]);
    });
});


test('moves on to the next engine when the search tab is closed while loading', async () => {
    fake.closedWhileLoading = ['https://www.google.com/'];
    fake.pages = { 'https://html.duckduckgo.com/html/': '<div class="result"><a class="result__a" href="https://duck.example/x">Duck</a></div>' };

    const result = body(await registry.call('web_search', { query: 'tides' }, context()));

    expect(result.engine).toBe('duckduckgo');
    expect(result.skipped).toEqual([{ engine: 'google', reason: 'The tab was closed before the page loaded' }]);
    expect(fake.created).toHaveLength(2);
});

test('a search that Google answers lists no skipped engines', async () => {
    fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };

    const result = body(await registry.call('web_search', { query: 'tides' }, context()));

    expect(Object.keys(result)).toEqual(['engine', 'query', 'results']);
    expect(result.results).toHaveLength(3);
});

test('waits for the reused tab to reach the new search url instead of reading the previous results', async () => {
    const results = (name: string) => `<div id="rso"><div class="g"><a href="https://${name}.example/"><h3>${name}</h3></a></div></div>`;
    fake.pages = { 'https://www.google.com/search?q=tides': results('tides'), 'https://www.google.com/search?q=currents': results('currents') };
    await registry.call('web_search', { query: 'tides' }, context());
    fake.staleCompleteOnUpdate = true;

    const second = body(await registry.call('web_search', { query: 'currents' }, context()));

    expect(second.results.map((result: { title: string }) => result.title)).toEqual(['currents']);
});

test('ignores the previous results page rewriting its own url while the next search loads', async () => {
    const results = (name: string) => `<div id="rso"><div class="g"><a href="https://${name}.example/"><h3>${name}</h3></a></div></div>`;
    fake.pages = { 'https://www.google.com/search?q=tides': results('tides'), 'https://www.google.com/search?q=currents': results('currents') };
    await registry.call('web_search', { query: 'tides' }, context());
    fake.oldPageRewritesUrl = true;

    const second = body(await registry.call('web_search', { query: 'currents' }, context()));

    expect(second.results.map((result: { title: string }) => result.title)).toEqual(['currents']);
});

test('reads whatever the search page shows once the load timeout passes', async () => {
    WEB_TIMEOUTS.loadMs = 20;
    fake.neverLoading = ['https://www.google.com/'];
    fake.pages = { 'https://www.google.com/search': GOOGLE_RESULTS };

    const result = body(await registry.call('web_search', { query: 'tides' }, context()));

    expect(result.engine).toBe('google');
});
