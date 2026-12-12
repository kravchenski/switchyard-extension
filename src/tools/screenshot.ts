import { cdp } from '../background/debugger.ts';
import { withoutOverlay } from '../background/presence.ts';
import { currentTab, unapprovedFrames, type SiteGrant } from '../background/permissions.ts';
import { runInTab } from '../background/scripting.ts';
import { embeddedFrames, type FrameBox } from '../content/frames.ts';
import type { Point } from './input.ts';
import { viewportSize } from './input.ts';
import { json, ToolError, type ToolResult } from './registry.ts';

const MAX_EDGE = 1568;
const SCALES_KEY = 'screenshotScales';

function toBase64(buffer: ArrayBuffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
}

async function scales() {
    const stored = await chrome.storage.session.get(SCALES_KEY);
    return (stored[SCALES_KEY] as Record<string, number> | undefined) ?? {};
}

export async function toViewport(tabId: number, [x, y]: [number, number]): Promise<Point> {
    const scale = (await scales())[tabId] ?? 1;
    return { x: Math.round(x / scale), y: Math.round(y / scale) };
}

async function capture(grant: SiteGrant) {
    const tab = await currentTab(grant);
    if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
    const viewport = await viewportSize(tab);
    const before = await runInTab(grant, embeddedFrames, { kind: 'visible' });
    const shot = await withoutOverlay(tab, () => cdp<{ data: string }>(tab.id, 'Page.captureScreenshot', { format: 'png' }));
    const after = await runInTab(grant, embeddedFrames, { kind: 'visible' });
    const blanks = distinct(await unapprovedFrames(grant, [...before, ...after]));
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot.data}`)).blob());
    return { viewport, bitmap, blanks };
}

function distinct(frames: FrameBox[]) {
    return [...new Map(frames.map(frame => [JSON.stringify(frame), frame])).values()];
}

function blankedNote(blanks: FrameBox[]) {
    if (!blanks.length) return {};
    const origins = [...new Set(blanks.map(frame => frame.origin ?? 'a site Switchyard cannot tell'))];
    return { blanked: `Embedded frames from sites the user has not approved are painted over: ${origins.join(', ')}` };
}

function fit(width: number, height: number) {
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function encode(bitmap: ImageBitmap, source: [number, number, number, number], size: { width: number; height: number }, blanks: FrameBox[], ratio: number) {
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, ...source, 0, 0, size.width, size.height);
    bitmap.close();
    const scaleX = size.width / source[2];
    const scaleY = size.height / source[3];
    context.fillStyle = '#808080';
    for (const frame of blanks) {
        context.fillRect((frame.x * ratio - source[0]) * scaleX, (frame.y * ratio - source[1]) * scaleY, frame.width * ratio * scaleX, frame.height * ratio * scaleY);
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
    return { data: toBase64(await blob.arrayBuffer()), ...size };
}

function withImage(info: Record<string, unknown>, data: string): ToolResult {
    return { content: [...json(info).content, { type: 'image', data, mimeType: 'image/jpeg' }] };
}

export async function screenshot(grant: SiteGrant) {
    const { viewport, bitmap, blanks } = await capture(grant);
    const image = await encode(bitmap, [0, 0, bitmap.width, bitmap.height], fit(viewport.width, viewport.height), blanks, bitmap.width / viewport.width);
    const scale = image.width / viewport.width;
    await chrome.storage.session.set({ [SCALES_KEY]: { ...await scales(), [grant.tabId]: scale } });
    return withImage({
        tabId: grant.tabId,
        url: (await currentTab(grant)).url,
        viewport,
        image: { width: image.width, height: image.height },
        note: scale === 1 ? 'Image pixels are viewport CSS pixels.' : 'Give computer coordinates in this image\'s pixels; they are scaled to the viewport for you.',
        ...blankedNote(blanks),
    }, image.data);
}

export async function zoom(grant: SiteGrant, region: [number, number, number, number]) {
    const start = await toViewport(grant.tabId, [region[0], region[1]]);
    const end = await toViewport(grant.tabId, [region[2], region[3]]);
    if (end.x <= start.x || end.y <= start.y) throw new ToolError('region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0');
    const { viewport, bitmap, blanks } = await capture(grant);
    const ratio = bitmap.width / viewport.width;
    const source: [number, number, number, number] = [start.x * ratio, start.y * ratio, (end.x - start.x) * ratio, (end.y - start.y) * ratio];
    const image = await encode(bitmap, source, fit(source[2], source[3]), blanks, ratio);
    return withImage({ tabId: grant.tabId, region: [start.x, start.y, end.x, end.y], image: { width: image.width, height: image.height }, ...blankedNote(blanks) }, image.data);
}
