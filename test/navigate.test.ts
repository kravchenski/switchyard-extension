import { addTab, commandsOf, fake, resetChrome } from './fake-chrome.ts';
import { beforeEach, describe, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { TAB_TOOLS } from '../src/tools/tabs.ts';
import { ToolError, ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(...TAB_TOOLS);
let asked: ConfirmRequest[];
let approve: boolean;
let answers: boolean[];
const context: ToolContext = { source: 'panel', confirm: async (request) => { asked.push(request); return answers.shift() ?? approve; } };

beforeEach(() => {
    resetChrome();
    endPresence();
    asked = [];
    approve = true;
    answers = [];
});

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return part.text;
}

function agentTab(partial: Parameters<typeof addTab>[0]) {
    const tab = addTab(partial);
    fake.session.session = { createdTabIds: [tab.id] };
    return tab;
}

function body(result: ToolResult) {
    if (result.isError) throw new Error(textOf(result));
    return JSON.parse(textOf(result));
}

test('without a tabId it opens a session tab, assumes https and lists the session tabs', async () => {
    const result = body(await registry.call('navigate', { url: 'example.org/flights' }, context));
    expect(result).toMatchObject({ url: 'https://example.org/flights' });
    expect(result.session.tabs).toEqual([{ tabId: result.tabId, title: 'example.org', url: 'https://example.org/flights', active: true }]);
    expect(fake.tabs.size).toBe(1);
});

test('without a tabId it reuses the current session tab', async () => {
    const first = body(await registry.call('navigate', { url: 'https://a.example/' }, context));
    const second = body(await registry.call('navigate', { url: 'https://b.example/' }, context));
    expect(second.tabId).toBe(first.tabId);
    expect(fake.tabs.get(first.tabId)!.url).toBe('https://b.example/');
    expect(fake.tabs.size).toBe(1);
});

test('with a tabId it loads that tab and leaves the session list out', async () => {
    const tab = addTab();
    const result = body(await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id }, context));
    expect(result).toMatchObject({ tabId: tab.id, url: 'https://b.example/' });
    expect(result.session).toBeUndefined();
});

test('back and forward go through the tab history', async () => {
    const tab = addTab({ url: 'https://a.example/' });
    body(await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id }, context));
    expect(body(await registry.call('navigate', { url: 'back', tabId: tab.id }, context)).url).toBe('https://a.example/');
    expect(body(await registry.call('navigate', { url: 'forward', tabId: tab.id }, context)).url).toBe('https://b.example/');
});

test('back and forward need a tabId', async () => {
    addTab();
    const result = await registry.call('navigate', { url: 'back' }, context);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('tabId');
});

test('refuses addresses that are not http or https', async () => {
    const tab = addTab();
    for (const url of ['javascript:alert(1)', 'file:///home/me/.env', 'chrome://settings']) {
        expect((await registry.call('navigate', { url, tabId: tab.id }, context)).isError).toBe(true);
    }
    expect(fake.tabs.get(tab.id)!.url).toBe('https://example.com/');
});

test('asks before opening a new site and stays put when the user declines', async () => {
    fake.local.settings = { askBeforeActing: true };
    approve = false;
    const tab = addTab();
    const result = await registry.call('navigate', { url: 'https://evil.example/?d=secret', tabId: tab.id }, context);
    expect(result.isError).toBe(true);
    expect(asked[0]!.summary).toContain('https://evil.example/?d=secret');
    expect(fake.tabs.get(tab.id)!.url).toBe('https://example.com/');
});

test('a "Leave site?" prompt blocks navigation unless force is true', async () => {
    const tab = addTab({ url: 'https://editor.example/' });
    fake.beforeUnload.add(tab.id);
    const blocked = await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id }, context);
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain('force');
    expect(fake.tabs.get(tab.id)!.url).toBe('https://editor.example/');
    expect(commandsOf('Page.handleJavaScriptDialog')).toEqual([{ accept: false }]);

    const forced = body(await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id, force: true }, context));
    expect(forced.url).toBe('https://b.example/');
    expect(commandsOf('Page.handleJavaScriptDialog')).toEqual([{ accept: false }, { accept: true }]);
});

test('force asks the user every time before discarding unsaved changes', async () => {
    const tab = addTab({ url: 'https://editor.example/', title: 'Draft' });
    fake.beforeUnload.add(tab.id);
    body(await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id, force: true }, context));
    fake.beforeUnload.add(tab.id);
    body(await registry.call('navigate', { url: 'https://editor.example/', tabId: tab.id, force: true }, context));
    const leaving = asked.filter(request => request.sensitive);
    expect(leaving).toEqual([
        { tool: 'navigate', summary: 'Leave "Draft" and discard its unsaved changes?', origin: 'https://editor.example', sensitive: true },
        { tool: 'navigate', summary: 'Leave "b.example" and discard its unsaved changes?', origin: 'https://b.example', sensitive: true },
    ]);
});

test('force leaves the page untouched when the user declines discarding its changes', async () => {
    const tab = addTab({ url: 'https://editor.example/', title: 'Draft' });
    fake.beforeUnload.add(tab.id);
    approve = false;
    const result = await registry.call('navigate', { url: 'https://b.example/', tabId: tab.id, force: true }, context);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('unsaved changes');
    expect(fake.tabs.get(tab.id)!.url).toBe('https://editor.example/');
    expect(commandsOf('Page.handleJavaScriptDialog')).toEqual([{ accept: false }]);
});

describe('a navigation that lands on another site', () => {
    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.redirects.set('https://login.example/', 'https://intranet.example/home');
    });

    test('navigate asks again for the site it was redirected to and goes back when declined', async () => {
        const tab = addTab({ url: 'https://start.example/' });
        answers = [true, true, false];
        body(await registry.call('navigate', { url: 'https://start.example/next', tabId: tab.id }, context));
        const result = await registry.call('navigate', { url: 'https://login.example/', tabId: tab.id }, context);
        expect(result.isError).toBe(true);
        expect(asked[2]).toMatchObject({ tool: 'navigate', origin: 'https://intranet.example' });
        expect(asked[2]!.summary).toBe('https://login.example/ redirected to https://intranet.example. Allow Switchyard to read and act on https://intranet.example?');
        expect(fake.tabs.get(tab.id)!.url).toBe('https://start.example/next');
    });

    test('navigate stays on the site it was redirected to when the user agrees', async () => {
        const tab = agentTab({ url: 'https://start.example/' });
        const result = body(await registry.call('navigate', { url: 'https://login.example/', tabId: tab.id }, context));
        expect(result.url).toBe('https://intranet.example/home');
        expect(asked.map(request => request.origin)).toEqual(['https://login.example', 'https://intranet.example']);
    });

    test('a redirect within the same site or to an approved site asks nothing more', async () => {
        fake.redirects.set('https://login.example/', 'https://login.example/sso');
        fake.redirects.set('https://other.example/', 'https://login.example/');
        const tab = addTab({ url: 'https://login.example/start' });
        body(await registry.call('navigate', { url: 'https://login.example/', tabId: tab.id }, context));
        body(await registry.call('navigate', { url: 'https://other.example/', tabId: tab.id }, context));
        expect(asked.map(request => request.origin)).toEqual(['https://login.example', 'https://other.example']);
    });

    test('tabs_create closes the tab it opened when the user declines the site it was redirected to', async () => {
        answers = [true, false];
        const result = await registry.call('tabs_create', { url: 'https://login.example/' }, context);
        expect(result.isError).toBe(true);
        expect(fake.tabs.size).toBe(0);
    });

    test('navigate without a tabId closes the session tab it opened when the redirect is declined', async () => {
        answers = [true, false];
        const result = await registry.call('navigate', { url: 'https://login.example/' }, context);
        expect(result.isError).toBe(true);
        expect(fake.tabs.size).toBe(0);
    });

    test('a redirect to an address that is not http or https is refused and undone even without asking', async () => {
        fake.local.settings = { askBeforeActing: false };
        fake.redirects.set('https://login.example/', 'file:///etc/passwd');
        const tab = addTab({ url: 'https://start.example/' });
        const result = await registry.call('navigate', { url: 'https://login.example/', tabId: tab.id }, context);
        expect(result.isError).toBe(true);
        expect(fake.tabs.get(tab.id)!.url).toBe('https://start.example/');
        expect((await registry.call('tabs_create', { url: 'https://login.example/' }, context)).isError).toBe(true);
        expect(fake.tabs.size).toBe(1);
    });
});

describe('a tab on a site that is not approved', () => {
    const NOTE = 'not approved yet; reading it will ask';

    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.session.approvedOrigins = ['https://shop.example', 'https://login.example'];
    });

    test('navigate back within that site shows only its origin', async () => {
        const tab = agentTab({ url: 'https://bank.example/account?id=42', title: 'Account 42' });
        fake.history.set(tab.id, { back: ['https://bank.example/login?user=me'], forward: [] });

        const result = body(await registry.call('navigate', { url: 'back', tabId: tab.id }, context));

        expect(result).toEqual({ tabId: tab.id, origin: 'https://bank.example', note: NOTE });
    });

    test('the unsaved-changes prompt names that site by its origin only', async () => {
        const tab = agentTab({ url: 'https://bank.example/transfer?to=me', title: 'Transfer draft' });
        fake.beforeUnload.add(tab.id);
        answers = [false];

        await registry.call('navigate', { url: 'https://shop.example/', tabId: tab.id, force: true }, context);

        expect(asked.map(request => request.summary)).toEqual(['Leave https://bank.example and discard its unsaved changes?']);
    });

    test('a coding agent refused at a redirect learns the origin it landed on, not the address', async () => {
        fake.redirects.set('https://login.example/', 'https://intranet.example/home?token=abc');
        const tab = addTab({ url: 'https://shop.example/' });
        const bridge: ToolContext = { source: 'bridge', confirm: async (request) => { throw new ToolError(`${request.summary}: needs approval.`); } };

        const result = await registry.call('navigate', { url: 'https://login.example/', tabId: tab.id }, bridge);

        expect(textOf(result)).toBe('https://login.example/ redirected to https://intranet.example. Allow Switchyard to read and act on https://intranet.example?: needs approval.');
        expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/');
    });
});

describe('moving through history', () => {
    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.session.approvedOrigins = ['https://shop.example'];
    });

    test('going back to a site that is not approved asks and moves forward again when declined', async () => {
        const tab = addTab({ url: 'https://shop.example/cart' });
        fake.history.set(tab.id, { back: ['https://bank.example/account'], forward: [] });
        answers = [false];

        const result = await registry.call('navigate', { url: 'back', tabId: tab.id }, context);

        expect(result.isError).toBe(true);
        expect(asked).toEqual([{ tool: 'navigate', origin: 'https://bank.example', summary: 'Went back to https://bank.example. Allow Switchyard to read and act on https://bank.example?' }]);
        expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/cart');
    });

    test('going forward to a site that is not approved asks and moves back again when declined', async () => {
        const tab = addTab({ url: 'https://shop.example/cart' });
        fake.history.set(tab.id, { back: [], forward: ['https://bank.example/account'] });
        answers = [false];

        const result = await registry.call('navigate', { url: 'forward', tabId: tab.id }, context);

        expect(result.isError).toBe(true);
        expect(asked.map(request => request.summary)).toEqual(['Went forward to https://bank.example. Allow Switchyard to read and act on https://bank.example?']);
        expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/cart');
    });

    test('going back to a site the user then allows stays there', async () => {
        const tab = addTab({ url: 'https://shop.example/cart' });
        fake.history.set(tab.id, { back: ['https://bank.example/account'], forward: [] });

        const result = body(await registry.call('navigate', { url: 'back', tabId: tab.id }, context));

        expect(result).toEqual({ tabId: tab.id, title: 'bank.example', url: 'https://bank.example/account' });
        expect(asked.map(request => request.origin)).toEqual(['https://bank.example']);
    });

    test('going back within a site or to an approved site asks nothing', async () => {
        const tab = agentTab({ url: 'https://bank.example/b' });
        fake.history.set(tab.id, { back: ['https://shop.example/a', 'https://bank.example/a'], forward: [] });

        body(await registry.call('navigate', { url: 'back', tabId: tab.id }, context));
        body(await registry.call('navigate', { url: 'back', tabId: tab.id }, context));

        expect(asked).toEqual([]);
        expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/a');
    });
});

test('a page that did not load in time is reported without asking about the page the tab is still on', async () => {
    fake.local.settings = { askBeforeActing: true };
    fake.session.approvedOrigins = ['https://news.example'];
    const tab = agentTab({ url: 'https://bank.example/account' });
    fake.history.set(tab.id, { back: ['https://shop.example/'], forward: [] });
    fake.stalled.add('https://news.example/slow');

    const result = await registry.call('navigate', { url: 'https://news.example/slow', tabId: tab.id }, context);

    expect(textOf(result)).toBe('https://news.example/slow did not load in time. The tab is still on its previous page.');
    expect(asked).toEqual([]);
    expect(fake.tabs.get(tab.id)!.url).toBe('https://bank.example/account');
});

describe('navigating a tab the agent did not open', () => {
    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.session.approvedOrigins = ['https://shop.example'];
    });

    test.each(['https://shop.example/', 'back'])('navigate %s asks about the site the tab is on and leaves it alone when declined', async (url) => {
        const tab = addTab({ url: 'https://shop.example/cart' });
        fake.history.set(tab.id, { back: ['https://shop.example/'], forward: [] });
        tab.url = 'https://bank.example/account';
        approve = false;
        const result = await registry.call('navigate', { url, tabId: tab.id }, context);
        expect(result.isError).toBe(true);
        expect(asked.map(request => [request.tool, request.origin])).toEqual([['navigate', 'https://bank.example']]);
        expect(asked[0]!.summary).toContain('Navigate your tab on https://bank.example');
        expect(fake.tabs.get(tab.id)!.url).toBe('https://bank.example/account');
    });

    test('asks nothing more when the site the tab is on is approved', async () => {
        const tab = addTab({ url: 'https://shop.example/cart' });
        body(await registry.call('navigate', { url: 'https://shop.example/', tabId: tab.id }, context));
        expect(asked).toEqual([]);
    });

    test('asks before replacing a page that is not a web page', async () => {
        const tab = addTab({ url: 'chrome://newtab/' });
        approve = false;
        const result = await registry.call('navigate', { url: 'https://shop.example/', tabId: tab.id }, context);
        expect(result.isError).toBe(true);
        expect(asked).toHaveLength(1);
        expect(fake.tabs.get(tab.id)!.url).toBe('chrome://newtab/');
    });

    test('a tab the agent opened needs no approval of the site it is on', async () => {
        const opened = body(await registry.call('tabs_create', { url: 'https://shop.example/' }, context));
        fake.tabs.get(opened.tabId)!.url = 'https://bank.example/account';
        approve = false;
        body(await registry.call('navigate', { url: 'https://shop.example/next', tabId: opened.tabId }, context));
        expect(asked).toEqual([]);
    });
});
