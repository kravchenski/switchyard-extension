import { afterEach, beforeEach, expect } from 'bun:test';
import { WEB_IO, WEB_TIMEOUTS } from '../src/tools/web.ts';
import type { ConfirmRequest, ToolContext, ToolResult } from '../src/tools/registry.ts';
import { parseHtml } from './html.ts';
import type { PublicRequestInit } from '../src/tools/http.ts';

export const GOOGLE_RESULTS = `
    <div id="rso">
      <div class="MjjYud"><div class="g"><a href="https://one.example/a"><h3>First</h3></a><div class="VwiC3b">One snippet</div></div></div>
      <div class="MjjYud"><div class="g"><a href="https://two.example/b"><h3>Second</h3></a><div class="VwiC3b">Two snippet</div></div></div>
      <div class="MjjYud"><div class="g"><a href="https://three.example/c"><h3>Third</h3></a><div class="VwiC3b">Three snippet</div></div></div>
    </div>`;
export const GOOGLE_CONSENT = '<h1>Before you continue to Google</h1><form action="https://consent.google.com/save">Accept all</form>';
export const DUCK_CHALLENGE = '<form id="challenge-form">Select all squares containing a duck</form>';
export const EXA_OFF = { engine: 'exa', reason: 'Exa is not reachable' };
export const BING_EMPTY = '<ol id="b_results"></ol>';

export interface FakeResponse {
    body?: string | Uint8Array<ArrayBuffer>;
    type?: string;
    status?: number;
    finalUrl?: string;
    redirectTo?: string;
    hang?: boolean;
    fail?: string;
}

export interface SentRequest {
    url: string;
    method: string;
    body: string;
    credentials?: RequestCredentials;
    redirect?: RequestRedirect;
    targetAddressSpace?: string;
}

interface FakeBrowser {
    pages: Record<string, string | FakeResponse>;
    requests: SentRequest[];
    tabCalls: string[];
    onFetch?: (url: string) => void;
    inFlight: number;
    maxInFlight: number;
    confirms: ConfirmRequest[];
    approve: boolean | 'auto';
    dns: Record<string, string[] | 'fail' | 'hang'>;
    lookups: string[];
}

export const PUBLIC_IP = '93.184.215.14';

function freshBrowser(): FakeBrowser {
    return { pages: {}, requests: [], tabCalls: [], onFetch: undefined, inFlight: 0, maxInFlight: 0, confirms: [], approve: true, dns: {}, lookups: [] };
}

export const fake: FakeBrowser = freshBrowser();

const originalChrome = globalThis.chrome;
const defaultTimeouts = { ...WEB_TIMEOUTS };
const defaultIo = { ...WEB_IO };

function responseFor(url: string): FakeResponse {
    const key = Object.keys(fake.pages).filter(prefix => url.startsWith(prefix)).sort((a, b) => b.length - a.length)[0];
    const page = key === undefined ? '<title>Blank</title>' : fake.pages[key]!;
    return typeof page === 'string' ? { body: page } : page;
}

async function fakeResolve(host: string) {
    fake.lookups.push(host);
    const answer = fake.dns[host] ?? [PUBLIC_IP];
    if (answer === 'fail') throw new Error('The DNS lookup answered HTTP 503');
    if (answer === 'hang') return new Promise<string[]>(() => undefined);
    return answer;
}

async function fakeFetch(input: RequestInfo | URL, init: PublicRequestInit = {}) {
    const url = String(input);
    fake.requests.push({ url, method: init.method ?? 'GET', body: init.body ? String(init.body) : '', credentials: init.credentials, redirect: init.redirect, targetAddressSpace: init.targetAddressSpace });
    fake.onFetch?.(url);
    const page = responseFor(url);
    if (page.hang) return new Promise<Response>(() => undefined);
    fake.inFlight += 1;
    fake.maxInFlight = Math.max(fake.maxInFlight, fake.inFlight);
    await new Promise(resolve => setTimeout(resolve, 2));
    fake.inFlight -= 1;
    if (page.fail) throw new TypeError(page.fail);
    if (page.redirectTo && init.redirect === 'manual') return opaqueRedirect(url);
    if (page.redirectTo) return fakeFetch(page.redirectTo, init);
    const response = new Response(page.body ?? '', { status: page.status ?? 200, headers: { 'content-type': page.type ?? 'text/html; charset=utf-8' } });
    Object.defineProperty(response, 'url', { value: page.finalUrl ?? url });
    return response;
}

function opaqueRedirect(url: string) {
    const response = new Response(null, { status: 200 });
    Object.defineProperty(response, 'type', { value: 'opaqueredirect' });
    Object.defineProperty(response, 'status', { value: 0 });
    Object.defineProperty(response, 'ok', { value: false });
    Object.defineProperty(response, 'url', { value: url });
    return response;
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

function recordTabCall(name: string) {
    return async () => {
        fake.tabCalls.push(name);
        return {};
    };
}

export function installFakeBrowser() {
    beforeEach(() => {
        Object.assign(fake, freshBrowser());
        WEB_IO.fetch = fakeFetch;
        WEB_IO.checksAddressSpace = false;
        WEB_IO.resolve = fakeResolve;
        WEB_IO.parse = async (html, url) => parseHtml(html, url);
        WEB_IO.exa = async () => { throw new Error(EXA_OFF.reason); };
        const store: Record<string, unknown> = {};
        globalThis.chrome = {
            tabs: { create: recordTabCall('create'), update: recordTabCall('update') },
            storage: {
                local: { get: async () => ({ settings: { askBeforeActing: true } }) },
                session: {
                    get: async (key: string) => ({ [key]: store[key] }),
                    set: async (values: Record<string, unknown>) => { Object.assign(store, values); },
                },
            },
        } as unknown as typeof chrome;
    });

    afterEach(() => {
        expect(fake.tabCalls).toEqual([]);
        Object.assign(WEB_TIMEOUTS, defaultTimeouts);
        Object.assign(WEB_IO, defaultIo);
        globalThis.chrome = originalChrome;
    });
}
