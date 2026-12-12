import { locateRef, snapshotPage, type ElementTarget } from '../content/snapshot.ts';
import { cdp } from '../background/debugger.ts';
import { runInTab } from '../background/scripting.ts';
import { pointAt } from '../background/presence.ts';
import { waitForLoad, type WorkTab } from '../background/session.ts';
import { isApproved } from '../background/permissions.ts';
import type { KeyPress } from './keys.ts';
import { ToolError } from './registry.ts';

export interface Point {
    x: number;
    y: number;
}

const DRAG_STEPS = 8;

/** A short outline attached to stale-ref errors so the model can retry without a wasted read_page. */
async function freshRefs(tab: WorkTab) {
    try {
        const snapshot = await runInTab(tab, snapshotPage, { mode: 'interactive', maxChars: 4000 });
        if (!(await isApproved(snapshot.url))) return '';
        return `\nCurrent page is "${snapshot.title}" (${snapshot.url}). Fresh refs:\n${snapshot.text}`;
    } catch {
        return '';
    }
}

export async function locate(tab: WorkTab, ref: string): Promise<ElementTarget> {
    const found = await runInTab(tab, locateRef, ref);
    if (!found) {
        const outline = await freshRefs(tab);
        throw new ToolError(`No element ${ref} on the page (it was removed or the page changed); ${outline ? `use the refs below instead of calling read_page again.${outline}` : 'call find or read_page to get a current ref.'}`);
    }
    if (found.offscreen) throw new ToolError(`${ref} could not be scrolled into view (it is at ${found.x}, ${found.y}); try another element or take a screenshot`);
    return found;
}

/** After a click or key the page often navigates; wait so the next tool call sees the loaded page. */
export async function settle(tab: WorkTab) {
    const current = await chrome.tabs.get(tab.id).catch(() => undefined);
    if (current?.status === 'loading') await waitForLoad(tab.id, 10_000);
}

export async function viewportSize(tab: WorkTab) {
    const metrics = await cdp<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(tab.id, 'Page.getLayoutMetrics');
    return { width: metrics.cssLayoutViewport.clientWidth, height: metrics.cssLayoutViewport.clientHeight };
}

async function mouse(tab: WorkTab, type: string, point: Point, extra: Record<string, unknown> = {}) {
    await cdp(tab.id, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...extra });
}

export async function clickAt(tab: WorkTab, point: Point, button: 'left' | 'right', clickCount: number, modifiers: number) {
    await pointAt(tab, point, true);
    await mouse(tab, 'mouseMoved', point, { modifiers });
    for (let count = 1; count <= clickCount; count++) {
        await mouse(tab, 'mousePressed', point, { button, clickCount: count, modifiers });
        await mouse(tab, 'mouseReleased', point, { button, clickCount: count, modifiers });
    }
}

export async function hoverAt(tab: WorkTab, point: Point) {
    await pointAt(tab, point, false);
    await mouse(tab, 'mouseMoved', point);
}

export async function dragBetween(tab: WorkTab, from: Point, to: Point, modifiers: number) {
    await pointAt(tab, from, false);
    await mouse(tab, 'mouseMoved', from, { modifiers });
    await mouse(tab, 'mousePressed', from, { button: 'left', clickCount: 1, buttons: 1, modifiers });
    for (let step = 1; step <= DRAG_STEPS; step++) {
        const point = { x: from.x + (to.x - from.x) * step / DRAG_STEPS, y: from.y + (to.y - from.y) * step / DRAG_STEPS };
        await mouse(tab, 'mouseMoved', point, { button: 'left', buttons: 1, modifiers });
    }
    await pointAt(tab, to, true);
    await mouse(tab, 'mouseReleased', to, { button: 'left', clickCount: 1, modifiers });
}

export async function wheelAt(tab: WorkTab, point: Point, deltaX: number, deltaY: number, modifiers: number) {
    await mouse(tab, 'mouseWheel', point, { deltaX, deltaY, modifiers });
}

export async function insertText(tab: WorkTab, text: string) {
    await cdp(tab.id, 'Input.insertText', { text });
}

export async function pressKeys(tab: WorkTab, presses: KeyPress[]) {
    for (const press of presses) {
        const base = { key: press.key, code: press.code, windowsVirtualKeyCode: press.keyCode, modifiers: press.modifiers };
        await cdp(tab.id, 'Input.dispatchKeyEvent', { ...base, type: press.text ? 'keyDown' : 'rawKeyDown', text: press.text });
        await cdp(tab.id, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
    }
}
