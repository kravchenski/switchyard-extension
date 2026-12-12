import { afterEach, beforeEach, expect } from 'bun:test';
import { WEB_IO, WEB_TIMEOUTS } from '../src/tools/web.ts';
import type { ConfirmRequest, ToolContext, ToolResult } from '../src/tools/registry.ts';
import { parseHtml } from './html.ts';

type Tab = chrome.tabs.Tab & { id: number };
type Listener = (...args: never[]) => void;

export const GROUP = 7;

export const GOOGLE_RESULTS = `
    <div id="rso">
      <div class="MjjYud"><div class="g"><a href="https://one.example/a"><h3>First</h3></a><div class="VwiC3b">One snippet</div></div></div>
      <div class="MjjYud"><div class="g"><a href="https://two.example/b"><h3>Second</h3></a><div class="VwiC3b">Two snippet</div></div></div>
      <div class="MjjYud"><div class="g"><a href="https://three.example/c"><h3>Third</h3></a><div class="VwiC3b">Three snippet</div></div></div>
    </div>`;
export const GOOGLE_CONSENT = '<h1>Before you continue to Google</h1><form action="https://consent.google.com/save">Accept all</form>';
export const DUCK_CHALLENGE = '<form id="challenge-form">Select all squares containing a duck</form>';
export const BING_EMPTY = '<ol id="b_results"></ol>';

export interface FakeResponse {
    body?: string | Uint8Array<ArrayBuffer>;
    type?: string;
    status?: number;
    finalUrl?: string;
    hang?: boolean;
    fail?: string;
}

export interface SentRequest {
    url: string;
    method: string;
    body: string;
    credentials?: RequestCredentials;
}

interface FakeBrowser {
    tabs: Map<number, Tab>;
    pages: Record<string, string | FakeResponse>;
    requests: SentRequest[];
    tabCalls: string[];
    onFetch?: (url: string) => void;
    inFlight: number;
    maxInFlight: number;
    created: { url?: string; active?: boolean }[];
    updated: { tabId: number; url?: string }[];
    removed: number[];
    grouped: number[];
    injected: unknown[];
    confirms: ConfirmRequest[];
    approve: boolean;
    closedWhileLoading: string[];
    neverLoading: string[];
    hangingReads: string[];
    staleCompleteOnUpdate: boolean;
    oldPageRewritesUrl: boolean;
    onRead?: (url: string) => void;
    openMax: number;
}

function freshBrowser(): FakeBrowser {
    return {
        tabs: new Map(), pages: {}, requests: [], tabCalls: [], onFetch: undefined, inFlight: 0, maxInFlight: 0, created: [], updated: [], removed: [], grouped: [], injected: [], confirms: [], approve: true, openMax: 0,
        closedWhileLoading: [], neverLoading: [], hangingReads: [], staleCompleteOnUpdate: false, oldPageRewritesUrl: false, onRead: undefined,
    };
}

export const fake: FakeBrowser = freshBrowser();

const originalChrome = globalThis.chrome;
const defaultTimeouts = { ...WEB_TIMEOUTS };
const defaultIo = { ...WEB_IO };

function event() {
    const listeners = new Set<Listener>();
    return {
        addListener: (listener: Listener) => listeners.add(listener),
        removeListener: (listener: Listener) => listeners.delete(listener),
        emit: (...args: unknown[]) => { for (const listener of [...listeners]) (listener as (...values: unknown[]) => void)(...args); },
    };
}

function responseFor(url: string): FakeResponse {
    const key = Object.keys(fake.pages).filter(prefix => url.startsWith(prefix)).sort((a, b) => b.length - a.length)[0];
    const page = key === undefined ? '<title>Blank</title>' : fake.pages[key]!;
    return typeof page === 'string' ? { body: page } : page;
}

function pageFor(url: string) {
    const body = responseFor(url).body ?? '';
    return typeof body === 'string' ? body : new TextDecoder().decode(body);
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}) {
    const url = String(input);
    fake.requests.push({ url, method: init.method ?? 'GET', body: init.body ? String(init.body) : '', credentials: init.credentials });
    fake.onFetch?.(url);
    const page = responseFor(url);
    if (page.hang) return new Promise<Response>(() => undefined);
    fake.inFlight += 1;
    fake.maxInFlight = Math.max(fake.maxInFlight, fake.inFlight);
    await new Promise(resolve => setTimeout(resolve, 2));
    fake.inFlight -= 1;
    if (page.fail) throw new TypeError(page.fail);
    const response = new Response(page.body ?? '', { status: page.status ?? 200, headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } });
    Object.defineProperty(response, 'url', { value: page.finalUrl ?? url });
    return response;
}

function recordTabCall(name: string) {
    fake.tabCalls.push(name);
}

export function context(): ToolContext {
    return {
        source: 'panel',
        confirm: async (request) => {
            fake.confirms.push(request);
            return fake.approve;
        },
    };
}

export function body(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    if (result.isError) throw new Error(part.text);
    return JSON.parse(part.text);
}

export function errorText(result: ToolResult) {
    const part = result.content[0]!;
    expect(result.isError).toBe(true);
    return part.type === 'text' ? part.text : '';
}

export function installFakeBrowser() {
    beforeEach(() => {
        Object.assign(fake, freshBrowser());
        WEB_IO.fetch = fakeFetch;
        WEB_IO.parse = async (html, url) => parseHtml(html, url);
        let nextId = 100;
        let openNow = 0;
        const store: Record<string, unknown> = {};
        const onUpdated = event();
        const onRemoved = event();
        const load = (tab: Tab) => {
            tab.status = 'loading';
            if (fake.closedWhileLoading.some(prefix => tab.url?.startsWith(prefix))) {
                setTimeout(() => void chrome.tabs.remove(tab.id), 1);
                return;
            }
            if (fake.neverLoading.some(prefix => tab.url?.startsWith(prefix))) return;
            setTimeout(() => {
                tab.status = 'complete';
                onUpdated.emit(tab.id, { status: 'complete' }, tab);
            }, 1);
        };
        globalThis.chrome = {
            tabGroups: {
                TAB_GROUP_ID_NONE: -1,
                get: async (id: number) => ({ id, windowId: 1 }),
                update: async () => ({}),
                onRemoved: event(),
            },
            tabs: {
                create: async ({ url, active }: { url?: string; active?: boolean }) => {
                    recordTabCall('create');
                    const tab = { id: nextId++, windowId: 1, groupId: -1, url, active: !!active, status: 'loading' } as Tab;
                    fake.tabs.set(tab.id, tab);
                    fake.created.push({ url, active });
                    openNow += 1;
                    fake.openMax = Math.max(fake.openMax, openNow);
                    load(tab);
                    return { ...tab };
                },
                update: async (tabId: number, { url }: { url?: string }) => {
                    const tab = fake.tabs.get(tabId);
                    if (!tab) throw new Error(`No tab with id: ${tabId}`);
                    recordTabCall('update');
                    fake.updated.push({ tabId, url });
                    if (fake.oldPageRewritesUrl) {
                        setTimeout(() => {
                            tab.url = `${tab.url}&rdr=1`;
                            onUpdated.emit(tab.id, { status: 'complete' }, tab);
                        }, 0);
                        setTimeout(() => {
                            tab.url = url;
                            load(tab);
                        }, 3);
                        return { ...tab };
                    }
                    if (fake.staleCompleteOnUpdate) {
                        setTimeout(() => onUpdated.emit(tab.id, { status: 'complete' }, tab), 0);
                        setTimeout(() => {
                            tab.url = url;
                            load(tab);
                        }, 3);
                        return { ...tab };
                    }
                    tab.url = url;
                    load(tab);
                    return { ...tab };
                },
                get: async (tabId: number) => {
                    const tab = fake.tabs.get(tabId);
                    if (!tab) throw new Error(`No tab with id: ${tabId}`);
                    return { ...tab };
                },
                remove: async (tabId: number) => {
                    if (!fake.tabs.delete(tabId)) throw new Error(`No tab with id: ${tabId}`);
                    fake.removed.push(tabId);
                    openNow -= 1;
                    onRemoved.emit(tabId);
                },
                group: async ({ tabIds }: { tabIds: number[] }) => {
                    for (const id of tabIds) {
                        fake.grouped.push(id);
                        const tab = fake.tabs.get(id);
                        if (tab) tab.groupId = GROUP;
                    }
                    return GROUP;
                },
                onUpdated,
                onRemoved,
            },
            storage: {
                local: { get: async () => ({ settings: { askBeforeActing: true } }) },
                session: {
                    get: async (key: string) => ({ [key]: store[key] }),
                    set: async (values: Record<string, unknown>) => { Object.assign(store, values); },
                    remove: async (key: string) => { delete store[key]; },
                },
            },
            scripting: {
                executeScript: async ({ target, func }: { target: { tabId: number }; func: unknown }) => {
                    fake.injected.push(func);
                    const url = fake.tabs.get(target.tabId)!.url ?? '';
                    fake.onRead?.(url);
                    if (fake.hangingReads.some(prefix => url.startsWith(prefix))) await new Promise(() => undefined);
                    await new Promise(resolve => setTimeout(resolve, 5));
                    return [{ result: parseHtml(pageFor(url), url) }];
                },
            },
        } as unknown as typeof chrome;
    });

    afterEach(() => {
        Object.assign(WEB_TIMEOUTS, defaultTimeouts);
        Object.assign(WEB_IO, defaultIo);
        globalThis.chrome = originalChrome;
    });
}
