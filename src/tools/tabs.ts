import { markActive } from '../background/presence.ts';
import { createdTabIds, forgetTabs, openSessionTab, originOf, resolveTab, sessionTab, sessionTabs, waitForLoad, workTab } from '../background/session.ts';
import { json, ToolError, type Tool, type ToolContext } from './registry.ts';
import { ensureUrlAllowed } from '../background/permissions.ts';
import { observedResult, observationProperties } from './observation.ts';

const tabId = { type: 'integer', description: 'Tab id from tabs_context.' } as const;

export function describeTab(tab: chrome.tabs.Tab) {
    return { tabId: tab.id, title: tab.title, url: tab.url, active: tab.active };
}

export function navigationUrl(url: string) {
    const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    if (!/^https?:\/\//i.test(full)) throw new ToolError('Switchyard opens only http and https addresses');
    return full;
}

async function allowOpening(url: string, tool: string, context: ToolContext) {
    const shown = url.length > 200 ? `${url.slice(0, 200)}…` : url;
    await ensureUrlAllowed(url, tool, `Open ${shown}`, context);
}

export async function sessionContext() {
    const tabs = await sessionTabs();
    const current = await sessionTab();
    if (!tabs.length) return { tabs: [], note: 'No session tabs yet. Open one with tabs_create, or navigate without a tabId.' };
    return { currentTabId: current?.id, tabs: tabs.map(describeTab) };
}

export const tabsContext: Tool = {
    name: 'tabs_context',
    description: 'List the tabs in this session\'s Switchyard tab group (tabId, title, url, active) and which one is current. Call it before any other browser tool in a conversation: tab ids from earlier conversations may be gone. With createIfEmpty, a missing group is created with one blank tab.',
    inputSchema: {
        type: 'object',
        properties: { createIfEmpty: { type: 'boolean', description: 'Create the session group with one blank tab when there is none.' } },
    },
    async run(args, context) {
        if (args.createIfEmpty && !await sessionTab()) await openSessionTab(undefined, context);
        return json(await sessionContext());
    },
};

export const tabsCreate: Tool = {
    name: 'tabs_create',
    description: 'Open a new tab in the session group and make it current. Tabs you open are yours to close with tabs_close when the task is done.',
    inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Address to open; https is assumed when the protocol is missing. Defaults to a blank tab.' } },
    },
    async run(args, context) {
        const url = typeof args.url === 'string' ? navigationUrl(args.url) : undefined;
        if (url) await allowOpening(url, 'tabs_create', context);
        return json(describeTab(await openSessionTab(url, context)));
    },
};

export const tabsClose: Tool = {
    name: 'tabs_close',
    description: 'Close tabs by id. Tabs you opened close at once; closing any other tab asks the user first.',
    inputSchema: {
        type: 'object',
        properties: {
            tabIds: { type: 'array', items: { type: 'integer' }, description: 'Tabs to close.' },
            tabId: { type: 'integer', description: 'A single tab to close.' },
        },
    },
    async run(args, context) {
        const tabIds = [...(args.tabIds as number[] | undefined) ?? [], ...typeof args.tabId === 'number' ? [args.tabId] : []];
        if (!tabIds.length) throw new ToolError('Pass tabIds or tabId');
        const tabs = await Promise.all(tabIds.map(id => resolveTab(id)));
        const created = await createdTabIds();
        const foreign = tabs.filter(tab => !created.includes(tab.id));
        if (foreign.length) {
            const titles = foreign.map(tab => `"${tab.title ?? tab.url}"`).join(', ');
            if (!await context.confirm({ tool: 'tabs_close', summary: `Close ${titles}` })) throw new ToolError('The user declined closing these tabs');
        }
        await chrome.tabs.remove(tabIds);
        await forgetTabs(tabIds);
        return json({ closed: tabIds, ...await sessionContext() });
    },
};

export const navigate: Tool = {
    name: 'navigate',
    description: 'Load a url in a tab, or go back, forward or reload. Waits for loading and returns page text and fresh refs by default; reuse them without another read_page/get_page_text. Set readMode=none to skip reading.',
    inputSchema: {
        type: 'object',
        properties: {
            tabId,
            url: { type: 'string', description: 'Address to open.' },
            action: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'History action instead of a url.' },
            ...observationProperties,
        },
    },
    async run(args, context) {
        const tab = await workTab(args.tabId as number | undefined, context);
        if (typeof args.url === 'string') {
            const url = navigationUrl(args.url);
            await allowOpening(url, 'navigate', context);
            await chrome.tabs.update(tab.id, { url });
        } else if (args.action === 'back') {
            await chrome.tabs.goBack(tab.id);
        } else if (args.action === 'forward') {
            await chrome.tabs.goForward(tab.id);
        } else if (args.action === 'reload') {
            await chrome.tabs.reload(tab.id);
        } else {
            throw new ToolError('Pass url or action');
        }
        await waitForLoad(tab.id);
        const loaded = await chrome.tabs.get(tab.id);
        return observedResult(loaded as chrome.tabs.Tab & { id: number }, { ...describeTab(loaded), origin: originOf(loaded.url) }, args);
    },
};

export const TAB_TOOLS = [tabsContext, tabsCreate, tabsClose, navigate];
