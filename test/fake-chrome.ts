export interface FakeTab {
    id: number;
    windowId: number;
    groupId: number;
    url: string;
    title: string;
    active: boolean;
    status: 'loading' | 'complete';
}

interface FakeGroup {
    id: number;
    windowId: number;
    title?: string;
    color?: string;
}

type Listener = (...args: never[]) => unknown;
type ScriptHandler = (func: unknown, args: unknown[], tabId: number) => unknown;
type CommandHandler = (method: string, params: Record<string, unknown> | undefined, tabId: number) => unknown;

function event() {
    const listeners = new Set<Listener>();
    return {
        listeners,
        addListener(listener: Listener) { listeners.add(listener); },
        removeListener(listener: Listener) { listeners.delete(listener); },
        fire(...args: unknown[]) { for (const listener of [...listeners]) (listener as (...values: unknown[]) => unknown)(...args); },
    };
}

const events = {
    updated: event(),
    removed: event(),
    detach: event(),
    debuggerEvent: event(),
};

export const fake = {
    tabs: new Map<number, FakeTab>(),
    groups: new Map<number, FakeGroup>(),
    session: {} as Record<string, unknown>,
    local: {} as Record<string, unknown>,
    commands: [] as { method: string; params?: Record<string, unknown>; tabId: number }[],
    injections: [] as { func: unknown; args: unknown[]; tabId: number }[],
    script: (() => undefined) as ScriptHandler,
    command: (() => ({})) as CommandHandler,
    beforeUnload: new Set<number>(),
    history: new Map<number, { back: string[]; forward: string[] }>(),
    redirects: new Map<string, string>(),
    stalled: new Set<string>(),
    nextTabId: 100,
    nextGroupId: 1,
};

export function resetChrome() {
    globalThis.chrome = chromeFake as unknown as typeof chrome;
    for (const tab of fake.tabs.values()) events.detach.fire({ tabId: tab.id });
    fake.tabs.clear();
    fake.groups.clear();
    fake.session = {};
    fake.local = { settings: { askBeforeActing: false } };
    fake.commands = [];
    fake.injections = [];
    fake.script = () => undefined;
    fake.command = () => ({});
    fake.beforeUnload.clear();
    fake.history.clear();
    fake.redirects.clear();
    fake.stalled.clear();
    fake.nextTabId = 100;
    fake.nextGroupId = 1;
}

export function addTab(partial: Partial<FakeTab> = {}) {
    const tab: FakeTab = {
        id: fake.nextTabId++, windowId: 1, groupId: -1, url: 'https://example.com/', title: 'Example', active: false, status: 'complete',
        ...partial,
    };
    fake.tabs.set(tab.id, tab);
    return tab;
}

function tabOrThrow(tabId: number) {
    const tab = fake.tabs.get(tabId);
    if (!tab) throw new Error(`No tab with id: ${tabId}.`);
    return tab;
}

function landing(url: string) {
    return fake.redirects.get(url) ?? url;
}

function finishNavigation(tab: FakeTab, url: string) {
    tab.url = landing(url);
    tab.title = new URL(tab.url).host || tab.url;
    tab.status = 'loading';
    events.updated.fire(tab.id, { status: 'loading' }, { ...tab });
    tab.status = 'complete';
    events.updated.fire(tab.id, { status: 'complete' }, { ...tab });
}

function navigateTab(tab: FakeTab, url: string) {
    const history = fake.history.get(tab.id) ?? { back: [], forward: [] };
    fake.history.set(tab.id, history);
    const go = () => {
        if (fake.stalled.has(url)) {
            events.updated.fire(tab.id, { status: 'loading' }, { ...tab });
            return;
        }
        history.back.push(tab.url);
        history.forward = [];
        finishNavigation(tab, url);
    };
    if (fake.beforeUnload.has(tab.id)) {
        pendingDialogs.set(tab.id, go);
        setTimeout(() => events.debuggerEvent.fire({ tabId: tab.id }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: '' }), 5);
        return;
    }
    go();
}

const pendingDialogs = new Map<number, () => void>();

const chromeFake = {
    runtime: { id: 'test', getManifest: () => ({ version: '0.0.0' }) },
    tabGroups: {
        TAB_GROUP_ID_NONE: -1,
        get: async (groupId: number) => {
            const group = fake.groups.get(groupId);
            if (!group) throw new Error(`No group with id: ${groupId}.`);
            return group;
        },
        update: async (groupId: number, props: Partial<FakeGroup>) => Object.assign(fake.groups.get(groupId)!, props),
    },
    tabs: {
        get: async (tabId: number) => ({ ...tabOrThrow(tabId) }),
        query: async (filter: { groupId?: number; active?: boolean; lastFocusedWindow?: boolean }) => [...fake.tabs.values()]
            .filter(tab => filter.groupId === undefined || tab.groupId === filter.groupId)
            .filter(tab => filter.active === undefined || tab.active === filter.active)
            .map(tab => ({ ...tab })),
        create: async (props: { url?: string; active?: boolean; windowId?: number }) => {
            if (props.active !== false) for (const tab of fake.tabs.values()) tab.active = false;
            const url = props.url ? landing(props.url) : 'chrome://newtab/';
            const tab = addTab({ url, title: props.url ? new URL(url).host : 'New Tab', active: props.active !== false, windowId: props.windowId ?? 1 });
            return { ...tab };
        },
        update: async (tabId: number, props: { url?: string; active?: boolean }) => {
            const tab = tabOrThrow(tabId);
            if (props.active) {
                for (const other of fake.tabs.values()) if (other.windowId === tab.windowId) other.active = false;
                tab.active = true;
            }
            if (props.url) navigateTab(tab, props.url);
            return { ...tab };
        },
        remove: async (tabIds: number | number[]) => {
            for (const tabId of [tabIds].flat()) {
                tabOrThrow(tabId);
                fake.tabs.delete(tabId);
                events.removed.fire(tabId);
            }
            for (const group of [...fake.groups.values()]) {
                if (![...fake.tabs.values()].some(tab => tab.groupId === group.id)) fake.groups.delete(group.id);
            }
        },
        group: async (options: { groupId?: number; tabIds: number[] }) => {
            const groupId = options.groupId ?? fake.nextGroupId++;
            if (!fake.groups.has(groupId)) fake.groups.set(groupId, { id: groupId, windowId: tabOrThrow(options.tabIds[0]!).windowId });
            for (const tabId of options.tabIds) tabOrThrow(tabId).groupId = groupId;
            return groupId;
        },
        goBack: async (tabId: number) => {
            const tab = tabOrThrow(tabId);
            const history = fake.history.get(tabId);
            const previous = history?.back.pop();
            if (!history || !previous) throw new Error('Cannot find a next page in history.');
            history.forward.push(tab.url);
            finishNavigation(tab, previous);
        },
        goForward: async (tabId: number) => {
            const tab = tabOrThrow(tabId);
            const history = fake.history.get(tabId);
            const next = history?.forward.pop();
            if (!history || !next) throw new Error('Cannot find a next page in history.');
            history.back.push(tab.url);
            finishNavigation(tab, next);
        },
        onUpdated: events.updated,
        onRemoved: events.removed,
    },
    windows: { update: async () => ({}) },
    storage: {
        local: {
            get: async (key: string) => ({ [key]: fake.local[key] }),
            set: async (values: Record<string, unknown>) => { Object.assign(fake.local, values); },
        },
        session: {
            get: async (key: string) => ({ [key]: fake.session[key] }),
            set: async (values: Record<string, unknown>) => { Object.assign(fake.session, structuredClone(values)); },
        },
    },
    scripting: {
        executeScript: async ({ target, func, args }: { target: { tabId: number }; func: unknown; args?: unknown[] }) => {
            fake.injections.push({ func, args: args ?? [], tabId: target.tabId });
            return [{ result: await fake.script(func, args ?? [], target.tabId) }];
        },
    },
    debugger: {
        attach: async () => {},
        detach: async () => {},
        onDetach: events.detach,
        onEvent: events.debuggerEvent,
        sendCommand: async (target: { tabId: number }, method: string, params?: Record<string, unknown>) => {
            fake.commands.push({ method, params, tabId: target.tabId });
            if (method === 'Page.handleJavaScriptDialog') {
                const go = pendingDialogs.get(target.tabId);
                pendingDialogs.delete(target.tabId);
                if (params?.accept && go) {
                    fake.beforeUnload.delete(target.tabId);
                    go();
                }
                return {};
            }
            return fake.command(method, params, target.tabId);
        },
    },
};

resetChrome();

export function commandsOf(method: string) {
    return fake.commands.filter(command => command.method === method).map(command => command.params);
}
