import { locateRef, snapshotPage, type ElementTarget } from '../content/snapshot.ts';
import { cdp } from '../background/debugger.ts';
import { ensureFocusFree, ensurePointFree } from '../background/frames.ts';
import { runInTab } from '../background/scripting.ts';
import { pointAt } from '../background/presence.ts';
import { originOf, waitForLoad, type WorkTab } from '../background/session.ts';
import { currentTab, type SiteGrant } from '../background/permissions.ts';
import type { KeyPress } from './keys.ts';
import { ToolError } from './registry.ts';

export interface Point {
    x: number;
    y: number;
}

const DRAG_STEPS = 8;

/** A short outline attached to stale-ref errors so the model can retry without a wasted read_page. */
async function freshRefs(grant: SiteGrant) {
    try {
        const snapshot = await runInTab(grant, snapshotPage, { mode: 'interactive', maxChars: 4000 });
        if (originOf(snapshot.url) !== grant.origin) return '';
        return `\nCurrent page is "${snapshot.title}" (${snapshot.url}). Fresh refs:\n${snapshot.text}`;
    } catch {
        return '';
    }
}

export async function locate(grant: SiteGrant, ref: string): Promise<ElementTarget> {
    const found = await runInTab(grant, locateRef, ref);
    if (!found) {
        const outline = await freshRefs(grant);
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

/** The layout viewport in CSS pixels, without scrollbars, and where it sits on the page. */
export async function layoutViewport(tab: WorkTab) {
    const { cssLayoutViewport: layout } = await cdp<{ cssLayoutViewport: { pageX?: number; pageY?: number; clientWidth: number; clientHeight: number } }>(tab.id, 'Page.getLayoutMetrics');
    return { pageX: layout.pageX ?? 0, pageY: layout.pageY ?? 0, width: layout.clientWidth, height: layout.clientHeight };
}

export async function viewportSize(tab: WorkTab) {
    const { width, height } = await layoutViewport(tab);
    return { width, height };
}

async function mouse(tab: WorkTab, type: string, point: Point, extra: Record<string, unknown> = {}) {
    await cdp(tab.id, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...extra });
}

/** Shows the cursor gliding to the point first, then checks the point, so nothing can move under it between the check and the input. */
async function arriveAt(grant: SiteGrant, point: Point, press: boolean) {
    const tab = await currentTab(grant);
    await pointAt(tab, point, press);
    await ensurePointFree(grant, point);
    return tab;
}

export async function clickAt(grant: SiteGrant, point: Point, button: 'left' | 'right', clickCount: number, modifiers: number) {
    const tab = await arriveAt(grant, point, true);
    await mouse(tab, 'mouseMoved', point, { modifiers });
    for (let count = 1; count <= clickCount; count++) {
        await ensurePointFree(grant, point);
        await mouse(tab, 'mousePressed', point, { button, clickCount: count, modifiers });
        await mouse(tab, 'mouseReleased', point, { button, clickCount: count, modifiers });
    }
}

export async function hoverAt(grant: SiteGrant, point: Point) {
    const tab = await arriveAt(grant, point, false);
    await mouse(tab, 'mouseMoved', point);
}

async function freePoint(grant: SiteGrant, points: Point[]) {
    for (const point of points) {
        if (await ensurePointFree(grant, point).then(() => true, () => false)) return point;
    }
    return points.at(-1)!;
}

export async function dragBetween(grant: SiteGrant, from: Point, to: Point, modifiers: number) {
    const tab = await arriveAt(grant, from, false);
    await mouse(tab, 'mouseMoved', from, { modifiers });
    await ensurePointFree(grant, from);
    await mouse(tab, 'mousePressed', from, { button: 'left', clickCount: 1, buttons: 1, modifiers });
    const trail = [from];
    try {
        for (let step = 1; step <= DRAG_STEPS; step++) {
            const point = { x: from.x + (to.x - from.x) * step / DRAG_STEPS, y: from.y + (to.y - from.y) * step / DRAG_STEPS };
            await ensurePointFree(grant, point);
            await mouse(tab, 'mouseMoved', point, { button: 'left', buttons: 1, modifiers });
            await ensurePointFree(grant, point);
            trail.unshift(point);
        }
        await pointAt(tab, to, true);
        await ensurePointFree(grant, to);
    } catch (error) {
        await mouse(tab, 'mouseReleased', await freePoint(grant, trail), { button: 'left', clickCount: 1, modifiers });
        throw error;
    }
    await mouse(tab, 'mouseReleased', to, { button: 'left', clickCount: 1, modifiers });
}

export async function wheelAt(grant: SiteGrant, point: Point, deltaX: number, deltaY: number, modifiers: number) {
    const tab = await currentTab(grant);
    await ensurePointFree(grant, point);
    await mouse(tab, 'mouseWheel', point, { deltaX, deltaY, modifiers });
}

export async function insertText(grant: SiteGrant, text: string) {
    await ensureFocusFree(grant);
    await cdp(grant.tabId, 'Input.insertText', { text });
}

/** Presses the keys repeat times, stopping as soon as the tab leaves the granted site or the focus moves into a frame of another one. */
export async function pressKeys(grant: SiteGrant, presses: KeyPress[], repeat = 1) {
    for (let round = 0; round < repeat; round++) {
        for (const press of presses) {
            await ensureFocusFree(grant);
            const base = { key: press.key, code: press.code, windowsVirtualKeyCode: press.keyCode, modifiers: press.modifiers };
            await cdp(grant.tabId, 'Input.dispatchKeyEvent', { ...base, type: press.text ? 'keyDown' : 'rawKeyDown', text: press.text });
            await cdp(grant.tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
        }
    }
}
