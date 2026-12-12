import { cdp } from '../background/debugger.ts';
import { blockedAreas, type Box } from '../background/frames.ts';
import { overlayAreas } from '../background/presence.ts';
import { currentTab, type SiteGrant } from '../background/permissions.ts';
import type { Point } from './input.ts';
import { layoutViewport } from './input.ts';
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
    const { pageX, pageY, ...viewport } = await layoutViewport(tab);
    const before = await blockedAreas(grant, viewport);
    const clip = { x: pageX, y: pageY, width: viewport.width, height: viewport.height, scale: 1 };
    const shot = await cdp<{ data: string }>(tab.id, 'Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false });
    const after = await blockedAreas(grant, viewport);
    const overlay = await overlayAreas(tab);
    const frames = [...new Map([...before, ...after].map(area => [JSON.stringify(area), area])).values()];
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot.data}`)).blob());
    return { viewport, bitmap, frames, paint: [...frames.map(area => area.box), ...overlay] };
}

function blankedNote(frames: { origin: string }[]) {
    if (!frames.length) return {};
    return { blanked: `Embedded frames from sites the user has not approved are painted over: ${[...new Set(frames.map(frame => frame.origin))].join(', ')}` };
}

function fit(width: number, height: number) {
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function encode(bitmap: ImageBitmap, source: [number, number, number, number], size: { width: number; height: number }, paint: Box[], ratio: number) {
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, ...source, 0, 0, size.width, size.height);
    bitmap.close();
    const scaleX = size.width / source[2];
    const scaleY = size.height / source[3];
    context.fillStyle = '#808080';
    for (const box of paint) {
        context.fillRect((box.x * ratio - source[0]) * scaleX, (box.y * ratio - source[1]) * scaleY, box.width * ratio * scaleX, box.height * ratio * scaleY);
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
    return { data: toBase64(await blob.arrayBuffer()), ...size };
}

function withImage(info: Record<string, unknown>, data: string): ToolResult {
    return { content: [...json(info).content, { type: 'image', data, mimeType: 'image/jpeg' }] };
}

export async function screenshot(grant: SiteGrant) {
    const { viewport, bitmap, frames, paint } = await capture(grant);
    const image = await encode(bitmap, [0, 0, bitmap.width, bitmap.height], fit(viewport.width, viewport.height), paint, bitmap.width / viewport.width);
    const scale = image.width / viewport.width;
    await chrome.storage.session.set({ [SCALES_KEY]: { ...await scales(), [grant.tabId]: scale } });
    return withImage({
        tabId: grant.tabId,
        url: (await currentTab(grant)).url,
        viewport,
        image: { width: image.width, height: image.height },
        note: scale === 1 ? 'Image pixels are viewport CSS pixels.' : 'Give computer coordinates in this image\'s pixels; they are scaled to the viewport for you.',
        ...blankedNote(frames),
    }, image.data);
}

export async function zoom(grant: SiteGrant, region: [number, number, number, number]) {
    const start = await toViewport(grant.tabId, [region[0], region[1]]);
    const end = await toViewport(grant.tabId, [region[2], region[3]]);
    if (end.x <= start.x || end.y <= start.y) throw new ToolError('region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0');
    const { viewport, bitmap, frames, paint } = await capture(grant);
    const ratio = bitmap.width / viewport.width;
    const source: [number, number, number, number] = [start.x * ratio, start.y * ratio, (end.x - start.x) * ratio, (end.y - start.y) * ratio];
    const image = await encode(bitmap, source, fit(source[2], source[3]), paint, ratio);
    return withImage({ tabId: grant.tabId, region: [start.x, start.y, end.x, end.y], image: { width: image.width, height: image.height }, ...blankedNote(frames) }, image.data);
}
