import { addTab, commandsOf, fake, resetChrome } from './fake-chrome.ts';
import { beforeEach, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { TAB_TOOLS } from '../src/tools/tabs.ts';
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

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return part.text;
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
