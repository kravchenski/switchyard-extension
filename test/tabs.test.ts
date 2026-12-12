import { addTab, fake, resetChrome } from './fake-chrome.ts';
import { beforeEach, describe, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { TAB_TOOLS, tabLine } from '../src/tools/tabs.ts';
import { ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(...TAB_TOOLS);
let asked: ConfirmRequest[];
let approve: boolean;
const context: ToolContext = { source: 'panel', confirm: async (request) => { asked.push(request); return approve; } };

beforeEach(() => {
    resetChrome();
    endPresence();
    asked = [];
    approve = true;
});

function body(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    if (result.isError) throw new Error(part.text);
    return JSON.parse(part.text);
}

test('tabs_context reports an empty session without opening tabs', async () => {
    addTab({ active: true });
    const result = body(await registry.call('tabs_context', {}, context));
    expect(result.tabs).toEqual([]);
    expect(fake.tabs.size).toBe(1);
});

test('tabs_context with createIfEmpty starts the session group with one blank tab, once', async () => {
    const first = body(await registry.call('tabs_context', { createIfEmpty: true }, context));
    const second = body(await registry.call('tabs_context', { createIfEmpty: true }, context));
    expect(first.tabs).toHaveLength(1);
    expect(first.currentTabId).toBe(first.tabs[0].tabId);
    expect(second).toEqual(first);
    const group = [...fake.groups.values()][0]!;
    expect(group.title).toBe('Switchyard');
    expect(fake.tabs.get(first.currentTabId)!.groupId).toBe(group.id);
});

test('tabs_context lists only session tabs with id, title, url and active', async () => {
    addTab({ title: 'Mail', url: 'https://mail.example/' });
    const created = body(await registry.call('tabs_create', { url: 'shop.example/item' }, context));
    const result = body(await registry.call('tabs_context', {}, context));
    expect(result.currentTabId).toBe(created.tabId);
    expect(result.tabs).toEqual([{ tabId: created.tabId, title: 'shop.example', url: 'https://shop.example/item', active: true }]);
});

test('tabs_create opens the url in the session group and makes it current', async () => {
    body(await registry.call('tabs_context', { createIfEmpty: true }, context));
    const created = body(await registry.call('tabs_create', { url: 'https://news.example/' }, context));
    const groupId = [...fake.groups.keys()][0];
    expect(fake.tabs.get(created.tabId)).toMatchObject({ url: 'https://news.example/', groupId });
    expect(body(await registry.call('tabs_context', {}, context)).currentTabId).toBe(created.tabId);
});

test('tabs_create without a url opens a blank session tab', async () => {
    const created = body(await registry.call('tabs_create', {}, context));
    expect(fake.tabs.get(created.tabId)!.url).toBe('chrome://newtab/');
    expect(asked).toEqual([]);
});

test('tabs_create asks before opening a new site and opens nothing when declined', async () => {
    fake.local.settings = { askBeforeActing: true };
    approve = false;
    const result = await registry.call('tabs_create', { url: 'https://evil.example/?d=secret' }, context);
    expect(result.isError).toBe(true);
    expect(asked[0]!.summary).toContain('https://evil.example/?d=secret');
    expect(fake.tabs.size).toBe(0);
});

test('tabs_create refuses addresses that are not http or https', async () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings']) {
        expect((await registry.call('tabs_create', { url }, context)).isError).toBe(true);
    }
    expect(fake.tabs.size).toBe(0);
});

test('tabs_close closes tabs the agent created without asking, by tabIds or tabId', async () => {
    const one = body(await registry.call('tabs_create', { url: 'https://a.example/' }, context));
    const two = body(await registry.call('tabs_create', { url: 'https://b.example/' }, context));
    const three = body(await registry.call('tabs_create', { url: 'https://c.example/' }, context));
    body(await registry.call('tabs_close', { tabIds: [one.tabId, two.tabId] }, context));
    body(await registry.call('tabs_close', { tabId: three.tabId }, context));
    expect(fake.tabs.size).toBe(0);
    expect(asked).toEqual([]);
});

test('tabs_close asks before closing a tab the agent did not open and keeps it when declined', async () => {
    const mine = addTab({ title: 'My draft' });
    approve = false;
    const result = await registry.call('tabs_close', { tabIds: [mine.id] }, context);
    expect(result.isError).toBe(true);
    expect(asked[0]!.summary).toContain('My draft');
    expect(fake.tabs.has(mine.id)).toBe(true);
});

test('tabs_close needs a tab id', async () => {
    expect((await registry.call('tabs_close', {}, context)).isError).toBe(true);
});

test('tabs_create stops at three open agent tabs and names them so the agent reuses or closes one', async () => {
    const opened = [];
    for (let index = 0; index < 3; index++) opened.push(body(await registry.call('tabs_create', { url: `https://site${index}.example/` }, context)).tabId);

    const fourth = await registry.call('tabs_create', { url: 'https://site3.example/' }, context);

    expect(fourth.isError).toBe(true);
    expect(fourth.content[0]!.type === 'text' && fourth.content[0]!.text).toContain(opened.join(', '));
    expect(fake.tabs.size).toBe(3);
});

test('a closed agent tab frees its place for a new one', async () => {
    const opened = [];
    for (let index = 0; index < 3; index++) opened.push(body(await registry.call('tabs_create', {}, context)).tabId);
    await registry.call('tabs_close', { tabId: opened[0] }, context);

    const next = await registry.call('tabs_create', {}, context);

    expect(next.isError).toBeFalsy();
});

test('a tab the user closed by hand no longer counts toward the limit', async () => {
    const opened = [];
    for (let index = 0; index < 3; index++) opened.push(body(await registry.call('tabs_create', {}, context)).tabId);
    await chrome.tabs.remove(opened[1]);

    const next = await registry.call('tabs_create', {}, context);

    expect(next.isError).toBeFalsy();
});

describe('tabs on sites that are not approved', () => {
    const NOTE = 'not approved yet; reading it will ask';

    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.session.approvedOrigins = ['https://shop.example'];
    });

    async function tabThatWandered() {
        const created = body(await registry.call('tabs_create', { url: 'https://shop.example/cart' }, context));
        Object.assign(fake.tabs.get(created.tabId)!, { url: 'https://bank.example/account?id=42', title: 'Account 42 balance' });
        return created.tabId as number;
    }

    test('tabs_context shows only the id and origin of a tab on a site that is not approved', async () => {
        const wandered = await tabThatWandered();
        const approved = body(await registry.call('tabs_create', { url: 'https://shop.example/item' }, context)).tabId;

        const result = body(await registry.call('tabs_context', {}, context));

        expect(result.tabs).toEqual([
            { tabId: wandered, origin: 'https://bank.example', active: false, note: NOTE },
            { tabId: approved, title: 'shop.example', url: 'https://shop.example/item', active: true },
        ]);
    });

    test('tabs_context shows every tab in full when asking before acting is off', async () => {
        const wandered = await tabThatWandered();
        fake.local.settings = { askBeforeActing: false };

        expect(body(await registry.call('tabs_context', {}, context)).tabs).toEqual([
            { tabId: wandered, title: 'Account 42 balance', url: 'https://bank.example/account?id=42', active: true },
        ]);
    });

    test('a blank tab shows its scheme only', async () => {
        const created = body(await registry.call('tabs_create', {}, context));

        expect(created).toEqual({ tabId: created.tabId, origin: 'chrome://newtab', active: true, note: 'not an http or https page; Switchyard does not read it' });
    });

    test('tabs_close names a tab on a site that is not approved by its origin, without its title', async () => {
        const foreign = addTab({ url: 'https://bank.example/account?id=42', title: 'Account 42 balance' });
        approve = false;

        await registry.call('tabs_close', { tabId: foreign.id }, context);

        expect(asked.at(-1)!.summary).toBe('Close https://bank.example');
    });

    test('tabs_close lists the remaining tabs without titles or paths of sites that are not approved', async () => {
        const wandered = await tabThatWandered();
        const other = body(await registry.call('tabs_create', { url: 'https://shop.example/item' }, context)).tabId;

        const result = body(await registry.call('tabs_close', { tabId: other }, context));

        expect(result.tabs).toEqual([{ tabId: wandered, origin: 'https://bank.example', active: false, note: NOTE }]);
    });

    test('the environment line of a tab shows its origin only until the site is approved', async () => {
        const wandered = await tabThatWandered();

        expect(await tabLine(await chrome.tabs.get(wandered))).toBe(`${wandered} https://bank.example (${NOTE})`);
        fake.session.approvedOrigins = ['https://bank.example'];
        expect(await tabLine(await chrome.tabs.get(wandered))).toBe(`${wandered} "Account 42 balance" https://bank.example/account?id=42`);
        expect(await tabLine(undefined)).toBe('none');
    });
});
