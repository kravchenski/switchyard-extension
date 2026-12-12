import { addTab, fake, resetChrome } from './fake-chrome.ts';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { snapshotPage, type FindCandidate, type Snapshot } from '../src/content/snapshot.ts';
import { PAGE_TOOLS } from '../src/tools/page.ts';
import { ToolRegistry, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(...PAGE_TOOLS);
const context: ToolContext = { source: 'panel', confirm: async () => true };
const originalFetch = globalThis.fetch;
let tab: ReturnType<typeof addTab>;
let candidates: FindCandidate[];
let gatewayCalls: { url: string; body: { model: string; messages: { role: string; content: string }[] } }[];
let gateway: (body: unknown) => Promise<Response>;

function candidate(ref: string, role: string, name: string, extra: Partial<FindCandidate> = {}): FindCandidate {
    return { ref, role, name, line: `[${ref}] ${role} ${JSON.stringify(name)}`, interactive: role !== 'heading' && role !== 'img', inViewport: true, ...extra };
}

beforeEach(() => {
    resetChrome();
    endPresence();
    tab = addTab({ title: 'Shop', url: 'https://shop.example/' });
    candidates = [];
    gatewayCalls = [];
    gateway = async () => new Response('{}', { status: 500 });
    fake.local.settings = { askBeforeActing: false, gatewayUrl: 'http://gateway.test', model: 'agent' };
    fake.script = (func, args) => {
        if (func !== snapshotPage) return undefined;
        const snapshot: Snapshot = {
            url: tab.url, title: tab.title, text: '', truncated: false, totalChars: 0,
            viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, pageHeight: 800 },
        };
        return (args[0] as { candidates?: boolean }).candidates ? { ...snapshot, candidates } : snapshot;
    };
    globalThis.fetch = (async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        gatewayCalls.push({ url, body });
        return gateway(body);
    }) as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    if (result.isError) throw new Error(part.text);
    return part.text;
}

async function refsFor(query: string) {
    const output = textOf(await registry.call('find', { tabId: tab.id, query }, context));
    return [...output.matchAll(/^\[(ref_\d+)\]/gm)].map(match => match[1]);
}

test('finds a search bar by placeholder and role, ahead of a search button and unrelated links', async () => {
    candidates = [
        candidate('ref_1', 'link', 'Research papers'),
        candidate('ref_2', 'button', 'Search'),
        candidate('ref_3', 'searchbox', '', { placeholder: 'Search products' }),
        candidate('ref_4', 'link', 'Home'),
    ];
    expect(await refsFor('search bar')).toEqual(['ref_3', 'ref_2']);
});

test('understands common purposes: a login button labelled "Sign in"', async () => {
    candidates = [
        candidate('ref_1', 'link', 'Forgot password?'),
        candidate('ref_2', 'button', 'Sign in'),
        candidate('ref_3', 'link', 'Create account'),
    ];
    expect((await refsFor('login button'))[0]).toBe('ref_2');
});

test('uses nearby text to tell identical buttons apart', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Add to cart', { nearby: 'Banana, 1 kg' }),
        candidate('ref_2', 'button', 'Add to cart', { nearby: 'Organic mango' }),
        candidate('ref_3', 'heading', 'Organic mango'),
    ];
    expect((await refsFor('add to cart button for organic mango'))[0]).toBe('ref_2');
});

test('matches fields by input type, name attribute and label', async () => {
    candidates = [
        candidate('ref_1', 'textbox', '', { type: 'email', attributes: 'user_email' }),
        candidate('ref_2', 'textbox', 'Full name', { label: 'Full name' }),
        candidate('ref_3', 'textbox', '', { type: 'password' }),
    ];
    expect((await refsFor('email field'))[0]).toBe('ref_1');
    expect((await refsFor('password input'))[0]).toBe('ref_3');
});

test('finds a close button by its aria label synonym', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Dismiss', { text: '×' }),
        candidate('ref_2', 'link', 'Privacy'),
    ];
    expect(await refsFor('close dialog')).toEqual(['ref_1']);
});

test('says when nothing matches without failing', async () => {
    candidates = [candidate('ref_1', 'link', 'Home')];
    const result = await registry.call('find', { tabId: tab.id, query: 'checkout button' }, context);
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain('No elements match');
});

test('returns at most 20 matches and asks for a more specific query', async () => {
    candidates = Array.from({ length: 30 }, (_, index) => candidate(`ref_${index + 1}`, 'link', `Shoe ${index + 1}`));
    const output = textOf(await registry.call('find', { tabId: tab.id, query: 'shoe' }, context));
    expect([...output.matchAll(/^\[ref_/gm)]).toHaveLength(20);
    expect(output).toContain('30');
    expect(output).toContain('more specific');
});

test('asks the gateway model to rank an ambiguous result and uses its order', async () => {
    candidates = [
        candidate('ref_1', 'link', 'Mango smoothie'),
        candidate('ref_2', 'link', 'Mango, organic'),
    ];
    gateway = async () => Response.json({ choices: [{ message: { content: '{"refs":["ref_2"]}' } }] });
    expect((await refsFor('mango'))[0]).toBe('ref_2');
    expect(gatewayCalls).toHaveLength(1);
    expect(gatewayCalls[0]!.url).toBe('http://gateway.test/v1/chat/completions');
    expect(gatewayCalls[0]!.body.messages.at(-1)!.content).toContain('ref_1');
});

test('keeps the lexical order when the gateway fails', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Next'),
        candidate('ref_2', 'button', 'Next'),
    ];
    gateway = async () => { throw new Error('offline'); };
    expect(await refsFor('next button')).toEqual(['ref_1', 'ref_2']);
    expect(gatewayCalls).toHaveLength(1);
});

test('falls back to the lexical order when the gateway is slow', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Next'),
        candidate('ref_2', 'button', 'Next'),
    ];
    gateway = () => new Promise(() => {});
    const started = Date.now();
    expect(await refsFor('next button')).toEqual(['ref_1', 'ref_2']);
    expect(Date.now() - started).toBeLessThan(3_000);
});

test('ignores refs the gateway invents', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Next'),
        candidate('ref_2', 'button', 'Next'),
    ];
    gateway = async () => Response.json({ choices: [{ message: { content: '{"refs":["ref_99","ref_2"]}' } }] });
    expect(await refsFor('next button')).toEqual(['ref_2', 'ref_1']);
});

test('reads "product titled X" as a search for X', async () => {
    candidates = [
        candidate('ref_1', 'link', 'Mango smoothie'),
        candidate('ref_2', 'link', 'Organic mango, 1 kg'),
    ];
    expect((await refsFor('product titled organic mango'))[0]).toBe('ref_2');
    expect(gatewayCalls).toEqual([]);
});

test('does not call the gateway when one element clearly matches', async () => {
    candidates = [
        candidate('ref_1', 'button', 'Accept all cookies'),
        candidate('ref_2', 'link', 'Cookie policy'),
    ];
    expect((await refsFor('accept cookies button'))[0]).toBe('ref_1');
    expect(gatewayCalls).toEqual([]);
});

test('needs a tabId and a query', async () => {
    expect((await registry.call('find', { query: 'x' }, context)).isError).toBe(true);
    expect((await registry.call('find', { tabId: tab.id }, context)).isError).toBe(true);
});
