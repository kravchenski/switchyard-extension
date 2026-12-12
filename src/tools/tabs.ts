import { markActive } from '../background/presence.ts';
import { leaveAndLoad } from '../background/navigation.ts';
import { createdTabIds, forgetTabs, openSessionTab, originOf, resolveTab, sessionTab, sessionTabs, waitForLoad, workTab, type WorkTab } from '../background/session.ts';
import { json, ToolError, type Tool, type ToolContext } from './registry.ts';
import { ensureOriginAllowed, ensureUrlAllowed, tabLabel, tabView, webOrigin } from '../background/permissions.ts';

const tabId = { type: 'integer', description: 'Tab id from tabs_context.' } as const;

async function describeTab(tab: chrome.tabs.Tab) {
    return { tabId: tab.id, ...await tabView(tab), active: tab.active };
}

export async function tabLine(tab: chrome.tabs.Tab | undefined) {
    if (!tab) return 'none';
    const view = await tabView(tab);
    return 'note' in view ? `${tab.id} ${view.origin ?? ''} (${view.note})` : `${tab.id} "${view.title ?? ''}" ${view.url ?? ''}`;
}

export function navigationUrl(url: string) {
    const full = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
    if (!/^https?:\/\//i.test(full)) throw new ToolError('Switchyard opens only http and https addresses');
    return full;
}

function shortUrl(url: string) {
    return url.length > 200 ? `${url.slice(0, 200)}…` : url;
}

async function allowOpening(url: string, tool: string, context: ToolContext) {
    await ensureUrlAllowed(url, tool, `Open ${shortUrl(url)}`, context);
}

async function allowLanding(requested: string, tabId: number, tool: string, context: ToolContext, leave: () => Promise<unknown>) {
    const landed = await chrome.tabs.get(tabId);
    if (originOf(landed.url) === originOf(requested)) return;
    try {
        const origin = webOrigin(landed.url);
        await ensureOriginAllowed(origin, tool, `${shortUrl(requested)} redirected to ${origin}. Allow Switchyard to read and act on ${origin}?`, context);
    } catch (error) {
        await leave();
        throw error;
    }
}

async function closeTab(tabId: number) {
    await chrome.tabs.remove(tabId);
    await forgetTabs([tabId]);
}

async function goBack(tabId: number) {
    await chrome.tabs.goBack(tabId).catch(() => undefined);
    await waitForLoad(tabId);
}

async function sessionContext() {
    const tabs = await sessionTabs();
    const current = await sessionTab();
    if (!tabs.length) return { tabs: [], note: 'No session tabs yet. Open one with tabs_create, or navigate without a tabId.' };
    return { currentTabId: current?.id, tabs: await Promise.all(tabs.map(describeTab)) };
}

export const tabsContext: Tool = {
    name: 'tabs_context',
    description: 'List the tabs in this session\'s Switchyard tab group (tabId, title, url, active) and which one is current. A tab on a site the user has not approved yet shows only its id and origin until reading it is allowed. Call it before any other browser tool in a conversation: tab ids from earlier conversations may be gone. With createIfEmpty, a missing group is created with one blank tab.',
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
    description: 'Open a new tab in the session group and make it current. Tabs you open are yours to close with tabs_close when the task is done. If the page redirects to another site, the user is asked about that site and the tab is closed when they decline.',
    inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Address to open; https is assumed when the protocol is missing. Defaults to a blank tab.' } },
    },
    async run(args, context) {
        const url = typeof args.url === 'string' ? navigationUrl(args.url) : undefined;
        if (url) await allowOpening(url, 'tabs_create', context);
        const tab = await openSessionTab(url, context);
        if (url) await allowLanding(url, tab.id, 'tabs_create', context, () => closeTab(tab.id));
        return json(await describeTab(await chrome.tabs.get(tab.id)));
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
            const titles = (await Promise.all(foreign.map(tabLabel))).join(', ');
            if (!await context.confirm({ tool: 'tabs_close', summary: `Close ${titles}` })) throw new ToolError('The user declined closing these tabs');
        }
        await chrome.tabs.remove(tabIds);
        await forgetTabs(tabIds);
        return json({ closed: tabIds, ...await sessionContext() });
    },
};

export const navigate: Tool = {
    name: 'navigate',
    description: 'Load a url in a tab and wait for it, or pass "back" / "forward" to move through its history (tabId required). Without a tabId the current session tab is used, created when needed, and the session tabs are listed in the result. If the page redirects to another site, the user is asked about that site and the tab goes back when they decline.',
    inputSchema: {
        type: 'object',
        properties: {
            url: { type: 'string', description: 'Address to open (https is assumed when the protocol is missing), or "back" / "forward".' },
            tabId,
            force: { type: 'boolean', description: 'Leave the page even if it asks to confirm leaving (unsaved changes). The user is asked every time before the changes are discarded.' },
        },
        required: ['url'],
    },
    async run(args, context) {
        const target = (args.url as string).trim();
        const explicit = args.tabId as number | undefined;
        const history = target === 'back' || target === 'forward';
        if (history && explicit === undefined) throw new ToolError(`navigate "${target}" needs a tabId`);
        const url = history ? undefined : navigationUrl(target);
        if (url) await allowOpening(url, 'navigate', context);
        const existing = explicit !== undefined ? explicit : (await sessionTab())?.id;
        const tab = existing === undefined ? await openSessionTab(url, context) : await workTab(existing, context);
        if (existing !== undefined) {
            const start = url ? () => chrome.tabs.update(tab.id, { url }) : target === 'back' ? () => chrome.tabs.goBack(tab.id) : () => chrome.tabs.goForward(tab.id);
            await leaveAndLoad(tab, start, args.force === true, context);
        }
        if (url) await allowLanding(url, tab.id, 'navigate', context, () => existing === undefined ? closeTab(tab.id) : goBack(tab.id));
        const loaded = await chrome.tabs.get(tab.id);
        await markActive(loaded as WorkTab, context.source);
        const result = { tabId: loaded.id, ...await tabView(loaded) };
        return json(explicit === undefined ? { ...result, session: await sessionContext() } : result);
    },
};

export const TAB_TOOLS = [tabsContext, tabsCreate, tabsClose, navigate];
