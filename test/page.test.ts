import { addTab, fake, pageNavigates, resetChrome } from './fake-chrome.ts';
import { beforeEach, describe, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { pageText, snapshotPage, type Snapshot } from '../src/content/snapshot.ts';
import { PAGE_TOOLS } from '../src/tools/page.ts';
import { ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(...PAGE_TOOLS);
const context: ToolContext = { source: 'panel', confirm: async () => true };
let tab: ReturnType<typeof addTab>;
let snapshot: Snapshot;
let text: { url: string; title: string; text: string; totalChars: number };

beforeEach(() => {
    resetChrome();
    endPresence();
    tab = addTab({ title: 'Shop', url: 'https://shop.example/' });
    snapshot = {
        url: tab.url, title: tab.title, text: '[ref_1] link "Home"\n[ref_2] button "Add to cart"', truncated: false, totalChars: 46,
        viewport: { width: 1280, height: 800, scrollX: 0, scrollY: 0, pageHeight: 2000 },
    };
    text = { url: tab.url, title: tab.title, text: 'Organic mango\nFresh and sweet', totalChars: 28 };
    fake.script = (func) => func === snapshotPage ? snapshot : func === pageText ? text : undefined;
});

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return part.text;
}

function snapshotOptions() {
    return fake.injections.filter(injection => injection.func === snapshotPage).map(injection => injection.args[0]);
}

test('read_page returns the whole outline with refs by default', async () => {
    const result = await registry.call('read_page', { tabId: tab.id }, context);
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain('[ref_2] button "Add to cart"');
    expect(textOf(result)).toContain('Viewport 1280x800');
    expect(snapshotOptions()).toEqual([{ mode: 'all', maxChars: 50_000, depth: 15 }]);
});

test('read_page passes filter, depth, ref_id and max_chars to the page', async () => {
    await registry.call('read_page', { tabId: tab.id, filter: 'interactive', depth: 3, ref_id: 'ref_7', max_chars: 1000 }, context);
    expect(snapshotOptions()).toEqual([{ mode: 'interactive', maxChars: 1000, depth: 3, rootRef: 'ref_7' }]);
});

test('read_page says how much was cut when the outline is truncated', async () => {
    snapshot = { ...snapshot, truncated: true, totalChars: 81_234 };
    const output = textOf(await registry.call('read_page', { tabId: tab.id, max_chars: 500 }, context));
    expect(output).toContain('81234');
    expect(output).toContain('ref_id');
});

test('read_page reports a ref_id that is not on the page', async () => {
    snapshot = { ...snapshot, missingRef: true };
    const result = await registry.call('read_page', { tabId: tab.id, ref_id: 'ref_99' }, context);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('ref_99');
});

test('page tools need a tabId', async () => {
    for (const name of ['read_page', 'get_page_text']) {
        expect((await registry.call(name, {}, context)).isError).toBe(true);
    }
});

test('page tools refuse pages that are not http or https', async () => {
    tab.url = 'file:///home/me/.env';
    expect((await registry.call('read_page', { tabId: tab.id }, context)).isError).toBe(true);
    expect(snapshotOptions()).toEqual([]);
});

function pageTextLimits() {
    return fake.injections.filter(injection => injection.func === pageText).map(injection => injection.args[0]);
}

test('get_page_text returns the page text, up to 50000 characters by default', async () => {
    const output = textOf(await registry.call('get_page_text', { tabId: tab.id }, context));
    expect(output).toContain('Organic mango\nFresh and sweet');
    expect(output).not.toContain('Truncated');
    expect(pageTextLimits()).toEqual([50_000]);
});

test('get_page_text honours max_chars and says how much was cut', async () => {
    text = { ...text, text: 'Organic mango', totalChars: 9_000 };
    const output = textOf(await registry.call('get_page_text', { tabId: tab.id, max_chars: 1000 }, context));
    expect(pageTextLimits()).toEqual([1000]);
    expect(output).toContain('9000');
});

test('get_page_text needs a tabId even when a tab is active', async () => {
    tab.active = true;
    const result = await registry.call('get_page_text', {}, context);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('tabId');
});

describe('reading needs the site approved', () => {
    const asked: ConfirmRequest[] = [];
    let approve = false;
    const asking: ToolContext = { source: 'panel', confirm: async (request) => { asked.push(request); return approve; } };

    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        asked.length = 0;
        approve = false;
    });

    test.each(['read_page', 'find', 'get_page_text'])('%s on an unapproved site asks first and reads nothing when declined', async (name) => {
        const result = await registry.call(name, { tabId: tab.id, query: 'cart' }, asking);
        expect(result.isError).toBe(true);
        expect(textOf(result)).not.toContain('Add to cart');
        expect(fake.injections.filter(injection => injection.func === snapshotPage || injection.func === pageText)).toEqual([]);
        expect(asked.map(request => [request.tool, request.origin])).toEqual([[name, 'https://shop.example']]);
    });

    test('reading asks once per site and then reads the tab where it is now', async () => {
        approve = true;
        tab.url = 'https://redirected.example/inbox';
        snapshot = { ...snapshot, url: tab.url };
        text = { ...text, url: tab.url };
        expect(textOf(await registry.call('get_page_text', { tabId: tab.id }, asking))).toContain('Organic mango');
        expect(textOf(await registry.call('read_page', { tabId: tab.id }, asking))).toContain('Add to cart');
        expect(asked.map(request => request.origin)).toEqual(['https://redirected.example']);
        expect(asked[0]!.summary).toContain('Read');
    });
});

describe('reading stays on the site that was approved', () => {
    const reads = () => fake.injections.filter(injection => injection.func === snapshotPage || injection.func === pageText);

    test.each(['read_page', 'find', 'get_page_text'])('%s reads nothing when the page moves to another site while the user approves', async (name) => {
        fake.local.settings = { askBeforeActing: true };
        const moving: ToolContext = { source: 'panel', confirm: async () => { pageNavigates(tab.id, 'https://mail.example/inbox'); return true; } };
        const result = await registry.call(name, { tabId: tab.id, query: 'cart' }, moving);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://shop.example');
        expect(textOf(result)).not.toContain('Add to cart');
        expect(reads()).toEqual([]);
    });

    test('reads nothing when the page moves between checking it and reading it', async () => {
        fake.probed = (id) => pageNavigates(id, 'https://shop.example/next');
        const result = await registry.call('get_page_text', { tabId: tab.id }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).not.toContain('Organic mango');
        expect(reads()).toEqual([]);
    });

    test.each(['read_page', 'find', 'get_page_text'])('%s drops a result the page reports from another site', async (name) => {
        snapshot = { ...snapshot, url: 'https://mail.example/inbox' };
        text = { ...text, url: 'https://mail.example/inbox' };
        const result = await registry.call(name, { tabId: tab.id, query: 'cart' }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).not.toContain('Add to cart');
        expect(textOf(result)).not.toContain('Organic mango');
    });
});
