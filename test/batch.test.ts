import { addTab, commandsOf, fake, resetChrome } from './fake-chrome.ts';
import { beforeEach, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { embeddedFrames } from '../src/content/frames.ts';
import { locateRef, pageText } from '../src/content/snapshot.ts';
import { askUser } from '../src/tools/ask.ts';
import { browserBatch } from '../src/tools/batch.ts';
import { computer } from '../src/tools/computer.ts';
import { PAGE_TOOLS } from '../src/tools/page.ts';
import { ToolRegistry, type ToolContext, type ToolResult } from '../src/tools/registry.ts';
import { TAB_TOOLS } from '../src/tools/tabs.ts';

const registry = new ToolRegistry().register(...TAB_TOOLS, computer, ...PAGE_TOOLS, askUser);
registry.register(browserBatch(registry));
const context: ToolContext = { source: 'panel', confirm: async () => true, ask: async () => 'yes' };
let tab: ReturnType<typeof addTab>;

beforeEach(() => {
    resetChrome();
    endPresence();
    tab = addTab({ url: 'https://shop.example/' });
    fake.script = (func, args) => {
        if (func === locateRef) return args[0] === 'ref_1' ? { x: 10, y: 20, tag: 'input', editable: true, offscreen: false } : null;
        if (func === pageText) return { url: tab.url, title: tab.title, text: 'Results for mango', totalChars: 17 };
        if (func === embeddedFrames) return [];
        return undefined;
    };
});

function texts(result: ToolResult) {
    return result.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n');
}

test('runs actions in order and returns every result', async () => {
    const result = await registry.call('browser_batch', {
        actions: [
            { tool: 'navigate', args: { tabId: tab.id, url: 'https://shop.example/search' } },
            { tool: 'computer', args: { tabId: tab.id, action: 'left_click', ref: 'ref_1' } },
            { tool: 'computer', args: { tabId: tab.id, action: 'type', text: 'mango' } },
            { tool: 'get_page_text', args: { tabId: tab.id } },
        ],
    }, context);
    expect(result.isError).toBeUndefined();
    const output = texts(result);
    expect(output.indexOf('1. navigate')).toBeLessThan(output.indexOf('2. computer left_click'));
    expect(output).toContain('Results for mango');
    expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/search');
    expect(commandsOf('Input.insertText')).toEqual([{ text: 'mango' }]);
});

test('stops at the first error and says what did not run', async () => {
    const result = await registry.call('browser_batch', {
        actions: [
            { tool: 'computer', args: { tabId: tab.id, action: 'left_click', ref: 'ref_404' } },
            { tool: 'computer', args: { tabId: tab.id, action: 'type', text: 'mango' } },
        ],
    }, context);
    expect(result.isError).toBe(true);
    expect(texts(result)).toContain('ref_404');
    expect(texts(result)).toContain('1 later action');
    expect(commandsOf('Input.insertText')).toEqual([]);
});

test('page tools inside a batch need an explicit tabId', async () => {
    addTab({ active: true });
    for (const action of [{ tool: 'navigate', args: { url: 'https://b.example/' } }, { tool: 'get_page_text', args: {} }]) {
        const result = await registry.call('browser_batch', { actions: [action] }, context);
        expect(result.isError).toBe(true);
        expect(texts(result)).toContain('tabId');
    }
    expect(fake.tabs.get(tab.id)!.url).toBe('https://shop.example/');
});

test('does not nest batches or ask the user from inside one', async () => {
    for (const action of [{ tool: 'browser_batch', args: { actions: [] } }, { tool: 'ask_user', args: { question: 'ok?' } }]) {
        expect((await registry.call('browser_batch', { actions: [action] }, context)).isError).toBe(true);
    }
});

test('needs at least one action', async () => {
    expect((await registry.call('browser_batch', { actions: [] }, context)).isError).toBe(true);
    expect((await registry.call('browser_batch', {}, context)).isError).toBe(true);
});

test('passes screenshots from batched actions through', async () => {
    fake.command = (method) => method === 'Page.getLayoutMetrics' ? { cssLayoutViewport: { clientWidth: 100, clientHeight: 100 } } : method === 'Page.captureScreenshot' ? { data: btoa('png') } : {};
    const globals = globalThis as unknown as Record<string, unknown>;
    const saved = { createImageBitmap: globals.createImageBitmap, OffscreenCanvas: globals.OffscreenCanvas };
    globals.createImageBitmap = async () => ({ width: 100, height: 100, close() {} });
    globals.OffscreenCanvas = class { getContext() { return { drawImage() {} }; } async convertToBlob() { return new Blob(['jpeg']); } };
    try {
        const result = await registry.call('browser_batch', { actions: [{ tool: 'computer', args: { tabId: tab.id, action: 'screenshot' } }] }, context);
        expect(result.content.some(part => part.type === 'image')).toBe(true);
    } finally {
        Object.assign(globals, saved);
    }
});

test('reading inside a batch needs the site approved like a direct call', async () => {
    fake.local.settings = { askBeforeActing: true };
    const declining: ToolContext = { ...context, confirm: async () => false };
    const result = await registry.call('browser_batch', {
        actions: [
            { tool: 'get_page_text', args: { tabId: tab.id } },
            { tool: 'computer', args: { tabId: tab.id, action: 'screenshot' } },
        ],
    }, declining);
    expect(result.isError).toBe(true);
    expect(texts(result)).not.toContain('Results for mango');
    expect(texts(result)).toContain('did not allow');
    expect(commandsOf('Page.captureScreenshot')).toEqual([]);
});
