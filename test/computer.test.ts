import { addTab, commandsOf, fake, pageNavigates, pageOpensTab, resetChrome, type FakeFrame } from './fake-chrome.ts';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { MAX_AGENT_TABS, watchOpenedTabs } from '../src/background/session.ts';
import { moveCursor, overlayBoxes } from '../src/content/overlay.ts';
import { locateRef, snapshotPage } from '../src/content/snapshot.ts';
import { computer } from '../src/tools/computer.ts';
import { ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(computer);
let asked: ConfirmRequest[];
let approve: boolean;
let viewport: { width: number; height: number };
let deviceScale: number;
let scrollbar: number;
let scroll: { x: number; y: number };
let draws: number[][];
let fills: number[][];
const context: ToolContext = { source: 'panel', confirm: async (request) => { asked.push(request); return approve; } };
const globals = globalThis as unknown as Record<string, unknown>;
const saved = { createImageBitmap: globals.createImageBitmap, OffscreenCanvas: globals.OffscreenCanvas };

class FakeCanvas {
    constructor(readonly width: number, readonly height: number) {}
    getContext() {
        return {
            fillStyle: '',
            drawImage: (_image: unknown, ...rect: number[]) => { draws.push([...rect, this.width, this.height]); },
            fillRect: (...rect: number[]) => { fills.push(rect); },
        };
    }
    async convertToBlob() {
        return new Blob(['jpeg']);
    }
}

beforeAll(() => {
    globals.createImageBitmap = async () => {
        const clip = commandsOf('Page.captureScreenshot').at(-1)?.clip as { width: number; height: number } | undefined;
        const surface = clip ?? { width: viewport.width + scrollbar, height: viewport.height };
        return { width: surface.width * deviceScale, height: surface.height * deviceScale, close() {} };
    };
    globals.OffscreenCanvas = FakeCanvas;
});

afterAll(() => {
    globals.createImageBitmap = saved.createImageBitmap;
    globals.OffscreenCanvas = saved.OffscreenCanvas;
});

let tab: ReturnType<typeof addTab>;

beforeEach(() => {
    resetChrome();
    endPresence();
    asked = [];
    approve = true;
    draws = [];
    fills = [];
    viewport = { width: 1280, height: 800 };
    deviceScale = 1;
    scrollbar = 0;
    scroll = { x: 0, y: 0 };
    tab = addTab({ url: 'https://shop.example/', active: true });
    fake.script = (func, args) => func === locateRef
        ? (args[0] === 'ref_5' ? { x: 100, y: 200, tag: 'button', editable: false, offscreen: false } : null)
        : undefined;
    fake.command = (method) => {
        if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { pageX: scroll.x, pageY: scroll.y, clientWidth: viewport.width, clientHeight: viewport.height } };
        if (method === 'Page.captureScreenshot') return { data: btoa('png') };
        return {};
    };
});

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return part.text;
}

async function run(args: Record<string, unknown>) {
    const result = await registry.call('computer', { tabId: tab.id, ...args }, context);
    if (result.isError) throw new Error(textOf(result));
    return result;
}

function mouseEvents() {
    return commandsOf('Input.dispatchMouseEvent').map(params => ({ type: params!.type, x: params!.x, y: params!.y, button: params!.button, clickCount: params!.clickCount, modifiers: params!.modifiers }));
}

test('left_click presses and releases at a coordinate', async () => {
    await run({ action: 'left_click', coordinate: [40, 60] });
    expect(mouseEvents().map(event => [event.type, event.x, event.y, event.button])).toEqual([
        ['mouseMoved', 40, 60, undefined],
        ['mousePressed', 40, 60, 'left'],
        ['mouseReleased', 40, 60, 'left'],
    ]);
});

test('a click can target a ref instead of a coordinate', async () => {
    const result = await run({ action: 'left_click', ref: 'ref_5' });
    expect(mouseEvents().filter(event => event.type === 'mousePressed').map(event => [event.x, event.y])).toEqual([[100, 200]]);
    expect(textOf(result)).toContain('ref_5');
});

test('a stale ref is an error and sends no input', async () => {
    const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', ref: 'ref_9' }, context);
    expect(result.isError).toBe(true);
    expect(mouseEvents()).toEqual([]);
});

test('a stale ref shows no outline of a page on a site that is not approved', async () => {
    fake.local.settings = { askBeforeActing: true };
    fake.script = (func, args) => func === snapshotPage
        ? { title: 'Account balance', url: 'https://bank.example/account', text: '[ref_1] button "Transfer"' }
        : func === locateRef && args[0] === 'ref_5' ? { x: 100, y: 200, tag: 'button', editable: false, offscreen: false } : null;
    const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', ref: 'ref_9' }, context);
    const text = JSON.stringify(result);
    expect(result.isError).toBe(true);
    expect(text).not.toContain('Account balance');
    expect(text).not.toContain('bank.example');
    expect(text).not.toContain('Transfer');
});

test('right, double and triple clicks use the right button and click counts', async () => {
    await run({ action: 'right_click', coordinate: [1, 1] });
    await run({ action: 'double_click', coordinate: [1, 1] });
    await run({ action: 'triple_click', coordinate: [1, 1] });
    const presses = mouseEvents().filter(event => event.type === 'mousePressed').map(event => [event.button, event.clickCount]);
    expect(presses).toEqual([['right', 1], ['left', 1], ['left', 2], ['left', 1], ['left', 2], ['left', 3]]);
});

test('modifiers are held during a click', async () => {
    await run({ action: 'left_click', coordinate: [5, 5], modifiers: 'ctrl+shift' });
    expect(mouseEvents().filter(event => event.type === 'mousePressed').map(event => event.modifiers)).toEqual([10]);
});

test('a click needs a coordinate or a ref', async () => {
    expect((await registry.call('computer', { tabId: tab.id, action: 'left_click' }, context)).isError).toBe(true);
    expect((await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [1] }, context)).isError).toBe(true);
});

test('page actions need a tabId', async () => {
    expect((await registry.call('computer', { action: 'screenshot' }, context)).isError).toBe(true);
});

test('type inserts text into the focused element after site approval', async () => {
    fake.local.settings = { askBeforeActing: true };
    await run({ action: 'type', text: 'Lisbon' });
    expect(commandsOf('Input.insertText')).toEqual([{ text: 'Lisbon' }]);
    expect(asked).toHaveLength(1);
});

test('declining site approval sends no input', async () => {
    fake.local.settings = { askBeforeActing: true };
    approve = false;
    const results = [
        await registry.call('computer', { tabId: tab.id, action: 'type', text: 'x' }, context),
        await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [1, 1] }, context),
        await registry.call('computer', { tabId: tab.id, action: 'key', text: 'Enter' }, context),
        await registry.call('computer', { tabId: tab.id, action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [9, 9] }, context),
    ];
    expect(results.every(result => result.isError)).toBe(true);
    expect(fake.commands.filter(command => command.method.startsWith('Input.'))).toEqual([]);
});

test('declining site approval reads no pixels and does not scroll or hover', async () => {
    fake.local.settings = { askBeforeActing: true };
    approve = false;
    const actions = [
        { action: 'screenshot' },
        { action: 'zoom', region: [0, 0, 10, 10] },
        { action: 'scroll', scroll_direction: 'down' },
        { action: 'scroll_to', ref: 'ref_5' },
        { action: 'hover', ref: 'ref_5' },
        { action: 'left_click', ref: 'ref_9' },
    ];
    for (const args of actions) {
        expect((await registry.call('computer', { tabId: tab.id, ...args }, context)).isError).toBe(true);
    }
    expect(asked.map(request => request.origin)).toEqual(Array(actions.length).fill('https://shop.example'));
    expect(fake.commands.filter(command => command.method.startsWith('Input.') || command.method === 'Page.captureScreenshot')).toEqual([]);
    expect(fake.injections.filter(injection => injection.func === locateRef || injection.func === snapshotPage)).toEqual([]);
});

test('a screenshot after approval asks once for the site', async () => {
    fake.local.settings = { askBeforeActing: true };
    await run({ action: 'screenshot' });
    await run({ action: 'zoom', region: [0, 0, 10, 10] });
    expect(asked).toHaveLength(1);
    expect(commandsOf('Page.captureScreenshot')).toHaveLength(2);
});

test('input is refused on pages that are not http or https', async () => {
    tab.url = 'chrome://settings/';
    const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [1, 1] }, context);
    expect(result.isError).toBe(true);
    expect(mouseEvents()).toEqual([]);
});

test('no computer action reads or touches pages that are not http or https', async () => {
    tab.url = 'file:///home/me/.env';
    for (const args of [{ action: 'screenshot' }, { action: 'zoom', region: [0, 0, 5, 5] }, { action: 'scroll', scroll_direction: 'down' }, { action: 'hover', coordinate: [1, 1] }]) {
        expect((await registry.call('computer', { tabId: tab.id, ...args }, context)).isError).toBe(true);
    }
    expect(fake.commands).toEqual([]);
});

test('key presses space-separated combos, repeated', async () => {
    await run({ action: 'key', text: 'ctrl+a Delete', repeat: 2 });
    const downs = commandsOf('Input.dispatchKeyEvent').filter(params => params!.type !== 'keyUp').map(params => [params!.key, params!.modifiers]);
    expect(downs).toEqual([['a', 2], ['Delete', 0], ['a', 2], ['Delete', 0]]);
});

test('key refuses page zoom shortcuts', async () => {
    for (const text of ['ctrl+plus', 'ctrl+=', 'cmd+minus', 'ctrl+0', 'ctrl+-']) {
        expect((await registry.call('computer', { tabId: tab.id, action: 'key', text }, context)).isError).toBe(true);
    }
    expect(commandsOf('Input.dispatchKeyEvent')).toEqual([]);
});

test('scroll turns ticks into wheel deltas, at the viewport center by default', async () => {
    await run({ action: 'scroll', scroll_direction: 'down' });
    await run({ action: 'scroll', scroll_direction: 'left', scroll_amount: 2, coordinate: [10, 20] });
    const wheels = commandsOf('Input.dispatchMouseEvent').filter(params => params!.type === 'mouseWheel').map(params => [params!.x, params!.y, params!.deltaX, params!.deltaY]);
    expect(wheels).toEqual([[640, 400, 0, 300], [10, 20, -200, 0]]);
});

test('scroll_to brings a ref into view without mouse input', async () => {
    const result = await run({ action: 'scroll_to', ref: 'ref_5' });
    expect(fake.injections.some(injection => injection.func === locateRef && injection.args[0] === 'ref_5')).toBe(true);
    expect(mouseEvents()).toEqual([]);
    expect(textOf(result)).toContain('ref_5');
});

test('hover moves the mouse without pressing', async () => {
    await run({ action: 'hover', ref: 'ref_5' });
    expect(mouseEvents().map(event => event.type)).toEqual(['mouseMoved']);
});

test('left_click_drag presses at the start and releases at the end', async () => {
    await run({ action: 'left_click_drag', start_coordinate: [10, 10], coordinate: [110, 60] });
    const events = mouseEvents();
    expect(events.find(event => event.type === 'mousePressed')).toMatchObject({ x: 10, y: 10 });
    expect(events.at(-1)).toMatchObject({ type: 'mouseReleased', x: 110, y: 60 });
    expect(events.filter(event => event.type === 'mouseMoved').length).toBeGreaterThan(2);
});

test('screenshot reports the viewport and maps later coordinates from image pixels', async () => {
    viewport = { width: 1920, height: 1080 };
    deviceScale = 2;
    const result = await run({ action: 'screenshot' });
    expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    const info = JSON.parse(textOf(result));
    expect(info.viewport).toEqual({ width: 1920, height: 1080 });
    expect(info.image).toEqual({ width: 1568, height: 882 });
    expect(draws.at(-1)).toEqual([0, 0, 3840, 2160, 0, 0, 1568, 882, 1568, 882]);
    await run({ action: 'left_click', coordinate: [784, 441] });
    expect(mouseEvents().find(event => event.type === 'mousePressed')).toMatchObject({ x: 960, y: 540 });
});

test('zoom crops a region of the viewport at device resolution', async () => {
    deviceScale = 2;
    const result = await run({ action: 'zoom', region: [100, 50, 300, 150] });
    expect(result.content[1]).toMatchObject({ type: 'image' });
    expect(draws.at(-1)).toEqual([200, 100, 400, 200, 0, 0, 400, 200, 400, 200]);
});

test('zoom needs a region with positive size', async () => {
    expect((await registry.call('computer', { tabId: tab.id, action: 'zoom', region: [10, 10, 5, 20] }, context)).isError).toBe(true);
});

test('wait pauses for up to 10 seconds', async () => {
    const started = Date.now();
    await run({ action: 'wait', duration: 0.05 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(40);
    expect((await registry.call('computer', { tabId: tab.id, action: 'wait', duration: 11 }, context)).isError).toBe(true);
});

test('unknown actions are rejected', async () => {
    expect((await registry.call('computer', { tabId: tab.id, action: 'javascript' }, context)).isError).toBe(true);
});

describe('input stays on the site that was approved', () => {
    const movingContext: ToolContext = { source: 'panel', confirm: async () => { pageNavigates(tab.id, 'https://mail.example/inbox'); return true; } };

    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
    });

    test.each([
        { action: 'left_click', coordinate: [40, 60] },
        { action: 'left_click', ref: 'ref_5' },
        { action: 'hover', coordinate: [40, 60] },
        { action: 'scroll', scroll_direction: 'down' },
        { action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [9, 9] },
        { action: 'type', text: 'hello' },
        { action: 'key', text: 'Enter' },
        { action: 'screenshot' },
        { action: 'zoom', region: [0, 0, 10, 10] },
    ])('$action sends nothing when the page moves to another site while the user approves', async (args) => {
        const result = await registry.call('computer', { tabId: tab.id, ...args }, movingContext);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://shop.example');
        expect(fake.commands.filter(command => command.method.startsWith('Input.') || command.method === 'Page.captureScreenshot')).toEqual([]);
        expect(fake.injections.filter(injection => injection.func === locateRef)).toEqual([]);
    });

    test('key with repeat stops when a press takes the page to another site', async () => {
        fake.local.settings = { askBeforeActing: false };
        fake.command = (method, params) => {
            if (method === 'Input.dispatchKeyEvent' && params?.type === 'keyUp') pageNavigates(tab.id, 'https://mail.example/inbox');
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'key', text: 'Tab', repeat: 5 }, context);
        expect(result.isError).toBe(true);
        expect(commandsOf('Input.dispatchKeyEvent').filter(params => params!.type === 'keyUp')).toHaveLength(1);
    });

    test('a screenshot taken while the page moves to another site is dropped', async () => {
        fake.local.settings = { askBeforeActing: false };
        fake.command = (method) => {
            if (method === 'Page.getLayoutMetrics') return { cssLayoutViewport: { clientWidth: viewport.width, clientHeight: viewport.height } };
            if (method === 'Page.captureScreenshot') {
                pageNavigates(tab.id, 'https://mail.example/inbox');
                return { data: btoa('png') };
            }
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'screenshot' }, context);
        expect(result.isError).toBe(true);
        expect(result.content.some(part => part.type === 'image')).toBe(false);
    });
});

describe('embedded frames from other sites', () => {
    const box = (x: number, y: number, width: number, height: number) => [x, y, x + width, y, x + width, y + height, x, y + height];
    const payFrame: FakeFrame = { id: 'pay', url: 'https://bank.example/transfer', owner: 10, quad: box(0, 100, 400, 300) };
    let overlay: { x: number; y: number; width: number; height: number }[];

    beforeEach(() => {
        fake.local.settings = { askBeforeActing: true };
        fake.session.approvedOrigins = ['https://shop.example', 'https://maps.example'];
        overlay = [];
        fake.script = (func, args) => {
            if (func === locateRef) return args[0] === 'ref_5' ? { x: 100, y: 200, tag: 'button', editable: false, offscreen: false } : null;
            if (func === overlayBoxes) return overlay;
            return undefined;
        };
    });

    const inputs = () => fake.commands.filter(command => command.method.startsWith('Input.'));

    test.each([
        { action: 'left_click', coordinate: [40, 160] },
        { action: 'left_click', ref: 'ref_5' },
        { action: 'hover', coordinate: [40, 160] },
        { action: 'scroll', scroll_direction: 'down', coordinate: [40, 160] },
        { action: 'left_click_drag', start_coordinate: [40, 160], coordinate: [500, 500] },
    ])('$action into a frame Chrome reports on a site that is not approved is refused and names that site', async (args) => {
        fake.frames = [payFrame];
        const result = await registry.call('computer', { tabId: tab.id, ...args }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://bank.example');
        expect(inputs()).toEqual([]);
    });

    test('a frame inside a closed shadow root is found too', async () => {
        fake.frames = [{ ...payFrame, closedShadow: true }];
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [40, 160] }, context);
        expect(result.isError).toBe(true);
        expect(inputs()).toEqual([]);
    });

    test('a frame on a site that is not approved and cannot be placed blocks input anywhere', async () => {
        fake.frames = [{ id: 'lost', url: 'https://bank.example/' }];
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [900, 50] }, context);
        expect(result.isError).toBe(true);
        expect(inputs()).toEqual([]);
    });

    test('a click into a frame on an approved site goes through', async () => {
        fake.frames = [{ ...payFrame, url: 'https://maps.example/embed' }];
        await run({ action: 'left_click', coordinate: [40, 160] });
        expect(mouseEvents().map(event => event.type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased']);
    });

    test('a frame that slides under the point while the cursor moves there stops the click', async () => {
        fake.script = (func) => {
            if (func === moveCursor) fake.frames = [payFrame];
            return undefined;
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [40, 160] }, context);
        expect(result.isError).toBe(true);
        expect(inputs()).toEqual([]);
    });

    test('a drag stops before a step that would enter a frame that appears during the drag, and lets go outside it', async () => {
        fake.command = (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') fake.frames = [{ ...payFrame, quad: box(150, 0, 100, 50) }];
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click_drag', start_coordinate: [10, 10], coordinate: [390, 10] }, context);
        expect(result.isError).toBe(true);
        const events = mouseEvents();
        expect(events.filter(event => (event.x as number) >= 150 && (event.x as number) <= 250)).toEqual([]);
        expect(events.at(-1)).toMatchObject({ type: 'mouseReleased' });
        expect(events.at(-1)!.x as number).toBeLessThan(150);
    });

    test.each([
        { action: 'type', text: 'hello' },
        { action: 'key', text: 'Enter' },
    ])('$action while the focus is in a frame on a site that is not approved is refused', async (args) => {
        fake.frames = [payFrame];
        fake.focus = 10;
        const result = await registry.call('computer', { tabId: tab.id, ...args }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://bank.example');
        expect(inputs()).toEqual([]);
    });

    test('typing is refused when the focus is behind a closed shadow root that holds such a frame', async () => {
        fake.frames = [{ ...payFrame, closedShadow: true }];
        fake.focus = 20_010;
        expect((await registry.call('computer', { tabId: tab.id, action: 'type', text: 'hello' }, context)).isError).toBe(true);
        expect(inputs()).toEqual([]);
    });

    test('typing is refused when Switchyard cannot tell where the focus is', async () => {
        fake.frames = [payFrame];
        fake.focus = 'unknown';
        expect((await registry.call('computer', { tabId: tab.id, action: 'type', text: 'hello' }, context)).isError).toBe(true);
        expect(inputs()).toEqual([]);
    });

    test('typing into the page itself goes through while such a frame is elsewhere', async () => {
        fake.frames = [payFrame];
        await run({ action: 'type', text: 'hello' });
        expect(commandsOf('Input.insertText')).toEqual([{ text: 'hello' }]);
    });

    test('a screenshot paints over frames on sites that are not approved and over the overlay, without hiding the overlay', async () => {
        fake.frames = [payFrame, { id: 'map', url: 'https://maps.example/embed', owner: 11, quad: box(500, 0, 100, 100) }];
        overlay = [{ x: 600, y: 700, width: 200, height: 40 }];
        const result = await run({ action: 'screenshot' });
        expect(fills).toContainEqual([0, 100, 400, 300]);
        expect(fills).toContainEqual([600, 700, 200, 40]);
        expect(fills).not.toContainEqual([500, 0, 100, 100]);
        expect(textOf(result)).toContain('https://bank.example');
        expect(textOf(result)).not.toContain('maps.example');
        expect(new Set(fake.injections.map(injection => (injection.func as { name: string }).name))).toEqual(new Set(['showOverlay', 'overlayBoxes']));
    });

    test('a screenshot is painted over entirely when such a frame cannot be placed', async () => {
        fake.frames = [{ id: 'lost', url: 'https://bank.example/' }];
        await run({ action: 'screenshot' });
        expect(fills).toContainEqual([0, 0, 1280, 800]);
    });

    test('a wide scrollbar does not move the painted rectangles off the frame', async () => {
        scrollbar = 640;
        fake.frames = [payFrame];
        await run({ action: 'screenshot' });
        expect(fills).toEqual([[0, 100, 400, 300]]);
    });

    test('the capture is clipped to the viewport of a scrolled page', async () => {
        scroll = { x: 30, y: 500 };
        fake.frames = [payFrame];
        await run({ action: 'zoom', region: [0, 0, 640, 400] });
        expect(commandsOf('Page.captureScreenshot').at(-1)).toMatchObject({ clip: { x: 30, y: 500, width: 1280, height: 800, scale: 1 }, captureBeyondViewport: false });
        expect(fills).toEqual([[0, 100, 400, 300]]);
    });

    test('a click checks the point again after the mouse moves there, before pressing', async () => {
        fake.command = (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseMoved') fake.frames = [payFrame];
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click', coordinate: [40, 160] }, context);
        expect(result.isError).toBe(true);
        expect(mouseEvents().map(event => event.type)).toEqual(['mouseMoved']);
    });

    test('a double click checks the point again before the second press', async () => {
        fake.command = (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') fake.frames = [payFrame];
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'double_click', coordinate: [40, 160] }, context);
        expect(result.isError).toBe(true);
        expect(mouseEvents().filter(event => event.type === 'mousePressed')).toHaveLength(1);
    });

    test('a drag checks each step again after moving there and lets go before a frame that slid under it', async () => {
        fake.command = (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseMoved' && params.buttons === 1 && params.x === 200) fake.frames = [{ ...payFrame, quad: box(150, 0, 100, 50) }];
            return {};
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'left_click_drag', start_coordinate: [40, 10], coordinate: [360, 10] }, context);
        expect(result.isError).toBe(true);
        const released = mouseEvents().filter(event => event.type === 'mouseReleased');
        expect(released).toHaveLength(1);
        expect(released[0]!.x as number).toBeLessThan(150);
    });

    test.each([
        { action: 'screenshot' },
        { action: 'zoom', region: [0, 0, 640, 400] },
    ])('$action of a page with a reflected frame on a site that is not approved is refused and names that site', async (args) => {
        fake.frames = [payFrame];
        fake.looks.set(10, { reflect: 'below 0px' });
        const result = await registry.call('computer', { tabId: tab.id, ...args }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('A frame from https://bank.example on this page is reflected or animated');
        expect(result.content.some(part => part.type === 'image')).toBe(false);
    });

    test('a screenshot is refused while an ancestor behind a closed shadow root animates such a frame', async () => {
        fake.frames = [{ ...payFrame, closedShadow: true }];
        fake.looks.set(20_010, { running: 1 });
        const result = await registry.call('computer', { tabId: tab.id, action: 'screenshot' }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://bank.example');
    });

    test('a screenshot is refused when such a frame starts to move during the capture', async () => {
        fake.frames = [payFrame];
        const answer = fake.command;
        fake.command = (method, params, tabId) => {
            if (method === 'Page.captureScreenshot') fake.looks.set(3, { running: 1 });
            return answer(method, params, tabId);
        };
        const result = await registry.call('computer', { tabId: tab.id, action: 'screenshot' }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://bank.example');
    });

    test('a screenshot is refused when the elements around such a frame cannot be inspected', async () => {
        fake.frames = [payFrame];
        fake.lookFails = true;
        const result = await registry.call('computer', { tabId: tab.id, action: 'screenshot' }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('https://bank.example');
    });

    test('a screenshot paints over elements with a backdrop filter over such a frame, inspected in an isolated world', async () => {
        fake.frames = [payFrame];
        fake.backdrops = [{ id: 70, quad: box(350, 50, 100, 100) }, { id: 71, quad: box(900, 600, 50, 50) }];
        await run({ action: 'screenshot' });
        expect(fills).toContainEqual([0, 100, 400, 300]);
        expect(fills).toContainEqual([350, 50, 100, 100]);
        expect(fills).not.toContainEqual([900, 600, 50, 50]);
        expect(commandsOf('DOM.resolveNode').every(params => params?.executionContextId === 1)).toBe(true);
    });

    test('painted rectangles follow the screenshot scale', async () => {
        viewport = { width: 3136, height: 1600 };
        fake.frames = [payFrame];
        await run({ action: 'screenshot' });
        expect(fills).toEqual([[0, 50, 200, 150]]);
    });
});

describe('tabs that an agent tab opens', () => {
    beforeAll(() => {
        watchOpenedTabs();
    });

    function agentTabs(count: number) {
        const extra = Array.from({ length: count - 1 }, () => addTab({ url: 'https://shop.example/other' }).id);
        fake.session.session = { createdTabIds: [tab.id, ...extra] };
    }

    function ctrlClickOpens(url: string) {
        fake.command = (method, params) => {
            if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased' && params.modifiers) pageOpensTab(tab.id, url);
            return {};
        };
    }

    function createdIds() {
        return (fake.session.session as { createdTabIds?: number[] } | undefined)?.createdTabIds ?? [];
    }

    test('a tab opened from an agent tab joins the agent tabs and the session group', async () => {
        agentTabs(1);
        ctrlClickOpens('https://shop.example/item');
        const result = await run({ action: 'left_click', coordinate: [5, 5], modifiers: 'ctrl' });
        const opened = [...fake.tabs.values()].find(candidate => candidate.openerTabId === tab.id)!;
        expect(createdIds()).toEqual([tab.id, opened.id]);
        expect(opened.groupId).not.toBe(-1);
        expect(JSON.stringify(result)).toContain(`Tab ${opened.id}`);
    });

    test('a tab opened past the limit is closed and the result says so', async () => {
        agentTabs(MAX_AGENT_TABS);
        ctrlClickOpens('https://shop.example/item');
        const result = await run({ action: 'left_click', coordinate: [5, 5], modifiers: 'ctrl' });
        expect([...fake.tabs.values()].some(candidate => candidate.openerTabId === tab.id)).toBe(false);
        expect(createdIds()).toHaveLength(MAX_AGENT_TABS);
        expect(JSON.stringify(result)).toContain('Closed');
    });

    test('a tab opened from a tab the agent did not open is left alone', async () => {
        fake.session.session = { createdTabIds: [] };
        ctrlClickOpens('https://shop.example/item');
        await run({ action: 'left_click', coordinate: [5, 5], modifiers: 'ctrl' });
        const opened = [...fake.tabs.values()].find(candidate => candidate.openerTabId === tab.id)!;
        expect(opened.groupId).toBe(-1);
        expect(createdIds()).toEqual([]);
    });
});
