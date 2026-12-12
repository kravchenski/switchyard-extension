import { embeddedFrames, type FrameQuery } from '../content/frames.ts';
import { locateRef, snapshotPage, type ElementTarget } from '../content/snapshot.ts';
import { cdp } from '../background/debugger.ts';
import { runInTab } from '../background/scripting.ts';
import { pointAt } from '../background/presence.ts';
import { originOf, waitForLoad, type WorkTab } from '../background/session.ts';
import { currentTab, unapprovedFrames, type SiteGrant } from '../background/permissions.ts';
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

export async function viewportSize(tab: WorkTab) {
    const metrics = await cdp<{ cssLayoutViewport: { clientWidth: number; clientHeight: number } }>(tab.id, 'Page.getLayoutMetrics');
    return { width: metrics.cssLayoutViewport.clientWidth, height: metrics.cssLayoutViewport.clientHeight };
}

async function ensureNoForeignFrame(grant: SiteGrant, query: FrameQuery, where: string) {
    const [frame] = await unapprovedFrames(grant, await runInTab(grant, embeddedFrames, query));
    if (frame) throw new ToolError(`${where} is inside an embedded ${frame.tag} from ${frame.origin ?? 'a site Switchyard cannot tell'}, which is not approved. Switchyard sends no input into it; to work there, open that page in a tab with navigate.`);
}

/** Fails unless the top frame under the point is on the granted site or an approved one, then returns the tab. */
async function pointTarget(grant: SiteGrant, point: Point) {
    await ensureNoForeignFrame(grant, { kind: 'point', x: point.x, y: point.y }, `The point (${Math.round(point.x)}, ${Math.round(point.y)})`);
    return currentTab(grant);
}

function ensureFocusOnSite(grant: SiteGrant) {
    return ensureNoForeignFrame(grant, { kind: 'focus' }, 'The focused element');
}

async function mouse(tab: WorkTab, type: string, point: Point, extra: Record<string, unknown> = {}) {
    await cdp(tab.id, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...extra });
}

export async function clickAt(grant: SiteGrant, point: Point, button: 'left' | 'right', clickCount: number, modifiers: number) {
    const tab = await pointTarget(grant, point);
    await pointAt(tab, point, true);
    await mouse(tab, 'mouseMoved', point, { modifiers });
    for (let count = 1; count <= clickCount; count++) {
        await mouse(tab, 'mousePressed', point, { button, clickCount: count, modifiers });
        await mouse(tab, 'mouseReleased', point, { button, clickCount: count, modifiers });
    }
}

export async function hoverAt(grant: SiteGrant, point: Point) {
    const tab = await pointTarget(grant, point);
    await pointAt(tab, point, false);
    await mouse(tab, 'mouseMoved', point);
}

export async function dragBetween(grant: SiteGrant, from: Point, to: Point, modifiers: number) {
    await pointTarget(grant, to);
    const tab = await pointTarget(grant, from);
    await pointAt(tab, from, false);
    await mouse(tab, 'mouseMoved', from, { modifiers });
    await mouse(tab, 'mousePressed', from, { button: 'left', clickCount: 1, buttons: 1, modifiers });
    for (let step = 1; step <= DRAG_STEPS; step++) {
        const point = { x: from.x + (to.x - from.x) * step / DRAG_STEPS, y: from.y + (to.y - from.y) * step / DRAG_STEPS };
        await mouse(tab, 'mouseMoved', point, { button: 'left', buttons: 1, modifiers });
    }
    await currentTab(grant);
    await pointAt(tab, to, true);
    await mouse(tab, 'mouseReleased', to, { button: 'left', clickCount: 1, modifiers });
}

export async function wheelAt(grant: SiteGrant, point: Point, deltaX: number, deltaY: number, modifiers: number) {
    const tab = await pointTarget(grant, point);
    await mouse(tab, 'mouseWheel', point, { deltaX, deltaY, modifiers });
}

export async function insertText(grant: SiteGrant, text: string) {
    await ensureFocusOnSite(grant);
    await cdp(grant.tabId, 'Input.insertText', { text });
}

/** Presses the keys repeat times, stopping as soon as the tab leaves the granted site or the focus moves into a frame of another one. */
export async function pressKeys(grant: SiteGrant, presses: KeyPress[], repeat = 1) {
    for (let round = 0; round < repeat; round++) {
        for (const press of presses) {
            await ensureFocusOnSite(grant);
            const base = { key: press.key, code: press.code, windowsVirtualKeyCode: press.keyCode, modifiers: press.modifiers };
            await cdp(grant.tabId, 'Input.dispatchKeyEvent', { ...base, type: press.text ? 'keyDown' : 'rawKeyDown', text: press.text });
            await cdp(grant.tabId, 'Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
        }
    }
}
