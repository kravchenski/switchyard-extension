import { cdp } from '../background/debugger.ts';
import { withoutOverlay } from '../background/presence.ts';
import type { WorkTab } from '../background/session.ts';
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

/** Coordinates the model reads off the last screenshot of a tab, converted to viewport CSS pixels. */
export async function toViewport(tabId: number, [x, y]: [number, number]): Promise<Point> {
    const scale = (await scales())[tabId] ?? 1;
    return { x: Math.round(x / scale), y: Math.round(y / scale) };
}

async function capture(tab: WorkTab) {
    if (!tab.active) await chrome.tabs.update(tab.id, { active: true });
    const viewport = await viewportSize(tab);
    const shot = await withoutOverlay(tab, () => cdp<{ data: string }>(tab.id, 'Page.captureScreenshot', { format: 'png' }));
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot.data}`)).blob());
    return { viewport, bitmap };
}

function fit(width: number, height: number) {
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function encode(bitmap: ImageBitmap, source: [number, number, number, number], size: { width: number; height: number }) {
    const canvas = new OffscreenCanvas(size.width, size.height);
    canvas.getContext('2d')!.drawImage(bitmap, ...source, 0, 0, size.width, size.height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
    return { data: toBase64(await blob.arrayBuffer()), ...size };
}

function withImage(info: Record<string, unknown>, data: string): ToolResult {
    return { content: [...json(info).content, { type: 'image', data, mimeType: 'image/jpeg' }] };
}

/** Captures the viewport so one image pixel is one CSS pixel, or less for very large viewports. */
export async function screenshot(tab: WorkTab) {
    const { viewport, bitmap } = await capture(tab);
    const image = await encode(bitmap, [0, 0, bitmap.width, bitmap.height], fit(viewport.width, viewport.height));
    const scale = image.width / viewport.width;
    await chrome.storage.session.set({ [SCALES_KEY]: { ...await scales(), [tab.id]: scale } });
    return withImage({
        tabId: tab.id,
        url: tab.url,
        viewport,
        image: { width: image.width, height: image.height },
        note: scale === 1 ? 'Image pixels are viewport CSS pixels.' : 'Give computer coordinates in this image\'s pixels; they are scaled to the viewport for you.',
    }, image.data);
}

/** Captures one region of the viewport at the device's full resolution, for reading small details. */
export async function zoom(tab: WorkTab, region: [number, number, number, number]) {
    const start = await toViewport(tab.id, [region[0], region[1]]);
    const end = await toViewport(tab.id, [region[2], region[3]]);
    if (end.x <= start.x || end.y <= start.y) throw new ToolError('region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0');
    const { viewport, bitmap } = await capture(tab);
    const ratio = bitmap.width / viewport.width;
    const source: [number, number, number, number] = [start.x * ratio, start.y * ratio, (end.x - start.x) * ratio, (end.y - start.y) * ratio];
    const image = await encode(bitmap, source, fit(source[2], source[3]));
    return withImage({ tabId: tab.id, region: [start.x, start.y, end.x, end.y], image: { width: image.width, height: image.height } }, image.data);
}
