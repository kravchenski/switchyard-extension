import { pageAddress } from '../src/background/scripting.ts';

export interface FakeTab {
    id: number;
    documentId: string;
    windowId: number;
    groupId: number;
    url: string;
    title: string;
    active: boolean;
    status: 'loading' | 'complete';
    openerTabId?: number;
}

interface FakeGroup {
    id: number;
    windowId: number;
    title?: string;
    color?: string;
}

/** A frame inside the page; owner is the backend node id of its element in the top DOM, absent when that element is out of reach. */
export interface FakeFrame {
    id: string;
    parentId?: string;
    url: string;
    owner?: number;
    quad?: number[] | null;
    closedShadow?: boolean;
    unlisted?: boolean;
}

interface FakeDomNode {
    nodeType: number;
    nodeName: string;
    backendNodeId: number;
    frameId?: string;
    children?: FakeDomNode[];
    shadowRoots?: FakeDomNode[];
    contentDocument?: FakeDomNode;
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
    created: event(),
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
    probed: (() => {}) as (tabId: number) => void,
    frames: [] as FakeFrame[],
    focus: 3 as number | null | 'unknown',
    looks: new Map<number, { reflect?: string; running?: number }>(),
    backdrops: [] as { id: number; quad: number[] }[],
    lookFails: false,
    command: (() => ({})) as CommandHandler,
    beforeUnload: new Set<number>(),
    history: new Map<number, { back: string[]; forward: string[] }>(),
    redirects: new Map<string, string>(),
    stalled: new Set<string>(),
    nextTabId: 100,
    nextGroupId: 1,
    nextDocumentId: 1,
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
    fake.probed = () => {};
    fake.frames = [];
    fake.focus = 3;
    fake.looks = new Map();
    fake.backdrops = [];
    fake.lookFails = false;
    fake.nextTabId = 100;
    fake.nextGroupId = 1;
    fake.nextDocumentId = 1;
}

function newDocumentId() {
    return `document-${fake.nextDocumentId++}`;
}

export function addTab(partial: Partial<FakeTab> = {}) {
    const tab: FakeTab = {
        id: fake.nextTabId++, documentId: newDocumentId(), windowId: 1, groupId: -1, url: 'https://example.com/', title: 'Example', active: false, status: 'complete',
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
    tab.documentId = newDocumentId();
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

function frameTree(id: string, url: string): unknown {
    const childFrames = fake.frames.filter(frame => (frame.parentId ?? 'main') === id && !frame.unlisted).map(frame => frameTree(frame.id, frame.url));
    return { frame: { id, url, ...id === 'main' ? {} : { parentId: fake.frames.find(frame => frame.id === id)?.parentId ?? 'main' } }, childFrames };
}

function ownerNodes(parentId: string): FakeDomNode[] {
    return fake.frames.filter(frame => (frame.parentId ?? 'main') === parentId && frame.owner !== undefined).map((frame) => {
        const owner = frame.owner!;
        const element: FakeDomNode = {
            nodeType: 1, nodeName: 'IFRAME', backendNodeId: owner, frameId: frame.id,
            contentDocument: { nodeType: 9, nodeName: '#document', backendNodeId: owner + 10_000, children: ownerNodes(frame.id) },
        };
        if (!frame.closedShadow) return element;
        return { nodeType: 1, nodeName: 'DIV', backendNodeId: owner + 20_000, shadowRoots: [{ nodeType: 11, nodeName: '#document-fragment', backendNodeId: owner + 30_000, children: [element] }] };
    });
}

function lookAnswer(params: Record<string, unknown> | undefined) {
    if (fake.lookFails) throw new Error('Cannot find context with specified id');
    const declaration = String(params?.functionDeclaration);
    if (declaration.includes('backdrop-filter')) return { result: { type: 'object', subtype: 'array', objectId: 'backdrops' } };
    const nodes = (params?.arguments as { objectId: string }[]).map(argument => Number(argument.objectId.slice(5)));
    return { result: { type: 'object', value: nodes.map(node => ({ reflect: fake.looks.get(node)?.reflect ?? 'none', running: fake.looks.get(node)?.running ?? 0 })) } };
}

function pageCommand(method: string, params: Record<string, unknown> | undefined, tab: FakeTab): { answer: unknown } | undefined {
    if (method === 'Page.getFrameTree') return { answer: { frameTree: frameTree('main', tab.url) } };
    if (method === 'DOM.getDocument' && params?.pierce) {
        const body = { nodeType: 1, nodeName: 'BODY', backendNodeId: 3, children: ownerNodes('main') };
        return { answer: { root: { nodeType: 9, nodeName: '#document', backendNodeId: 1, children: [{ nodeType: 1, nodeName: 'HTML', backendNodeId: 2, children: [body] }] } } };
    }
    if (method === 'DOM.getBoxModel') {
        const backdrop = fake.backdrops.find(candidate => `node-${candidate.id}` === params?.objectId);
        if (backdrop) return { answer: { model: { border: backdrop.quad } } };
        const frame = fake.frames.find(candidate => candidate.owner === params?.backendNodeId);
        if (!frame || frame.quad === null) throw new Error('Could not compute box model.');
        return { answer: { model: { border: frame.quad ?? [0, 0, 0, 0, 0, 0, 0, 0] } } };
    }
    if (method === 'DOM.resolveNode') return { answer: { object: { type: 'object', objectId: `node-${params?.backendNodeId}` } } };
    if (method === 'Runtime.callFunctionOn') return { answer: lookAnswer(params) };
    if (method === 'Runtime.getProperties' && params?.objectId === 'backdrops') {
        const items = fake.backdrops.map((backdrop, index) => ({ name: String(index), value: { type: 'object', objectId: `node-${backdrop.id}` } }));
        return { answer: { result: [...items, { name: 'length', value: { type: 'number', value: items.length } }] } };
    }
    if (method === 'Runtime.releaseObjectGroup') return { answer: {} };
    if (method === 'Page.createIsolatedWorld') return { answer: { executionContextId: 1 } };
    if (method === 'Runtime.evaluate') {
        if (fake.focus === 'unknown') throw new Error('Cannot find context with specified id');
        return { answer: { result: fake.focus === null ? { type: 'object', subtype: 'null' } : { type: 'object', objectId: `node-${fake.focus}` } } };
    }
    if (method === 'DOM.describeNode') return { answer: { node: { backendNodeId: Number(String(params?.objectId).slice(5)) } } };
    if (method === 'Runtime.releaseObject') return { answer: {} };
    return undefined;
}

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
        onCreated: events.created,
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
        executeScript: async ({ target, func, args }: { target: { tabId: number; documentIds?: string[] }; func: unknown; args?: unknown[] }) => {
            const tab = tabOrThrow(target.tabId);
            if (func === pageAddress) {
                const probe = { result: tab.url, documentId: tab.documentId };
                fake.probed(tab.id);
                return [probe];
            }
            if (target.documentIds && !target.documentIds.includes(tab.documentId)) throw new Error(`No document with id: ${target.documentIds[0]}.`);
            fake.injections.push({ func, args: args ?? [], tabId: target.tabId });
            return [{ result: await fake.script(func, args ?? [], target.tabId), documentId: tab.documentId }];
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
            const page = pageCommand(method, params, tabOrThrow(target.tabId));
            return page ? page.answer : fake.command(method, params, target.tabId);
        },
    },
};

resetChrome();

export function commandsOf(method: string) {
    return fake.commands.filter(command => command.method === method).map(command => command.params);
}

/** The page in the tab goes to another address on its own, as a script or a redirect would. */
export function pageNavigates(tabId: number, url: string) {
    finishNavigation(tabOrThrow(tabId), url);
}

/** The page in a tab opens a new tab, as a ctrl-click, a middle click or window.open would. */
export function pageOpensTab(openerTabId: number, url: string) {
    const opener = tabOrThrow(openerTabId);
    const tab = addTab({ url, title: new URL(url).host, windowId: opener.windowId, openerTabId });
    events.created.fire({ ...tab });
    return tab;
}
