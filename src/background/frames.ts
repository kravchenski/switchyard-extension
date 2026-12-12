import { ToolError } from '../tools/registry.ts';
import { cdp } from './debugger.ts';
import { currentTab, frameAllowance, type SiteGrant } from './permissions.ts';

export type Quad = readonly number[];

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface FrameRecord {
    id: string;
    parentId?: string;
    url: string;
}

export interface OwnerRecord {
    frameId: string;
    backendNodeId: number;
    quad: Quad | null;
}

export interface DomNode {
    nodeType: number;
    nodeName: string;
    backendNodeId: number;
    frameId?: string;
    children?: DomNode[];
    shadowRoots?: DomNode[];
    contentDocument?: DomNode;
}

export interface BlockedFrame {
    origin: string | null;
    ownerId: number;
    quad: Quad | null;
}

export type Blocked = { kind: 'everywhere'; origin: string | null } | { kind: 'frames'; frames: BlockedFrame[] };

const INHERITING = /^about:(blank|srcdoc)$/;

function ownOrigin(url: string) {
    try {
        const origin = new URL(url).origin;
        return /^https?:\/\//.test(origin) ? origin : null;
    } catch {
        return null;
    }
}

/** Which frames of the page are on sites the user has not approved, and where their elements are; an unplaceable one blocks everything. */
export function blockedFrames(frames: FrameRecord[], owners: OwnerRecord[], allowed: (origin: string) => boolean): Blocked {
    const byId = new Map(frames.map(frame => [frame.id, frame]));
    const ownerOf = new Map(owners.map(owner => [owner.frameId, owner]));
    const originOf = (frame: FrameRecord): string | null => {
        const parent = frame.parentId === undefined ? undefined : byId.get(frame.parentId);
        return INHERITING.test(frame.url) && parent ? originOf(parent) : ownOrigin(frame.url);
    };
    const isAllowed = (origin: string | null) => origin !== null && allowed(origin);
    const top = frames.find(frame => frame.parentId === undefined || !byId.has(frame.parentId));
    if (!top || !isAllowed(originOf(top))) return { kind: 'everywhere', origin: top ? originOf(top) : null };
    const found = new Map<number, BlockedFrame>();
    for (const frame of frames) {
        if (frame === top) continue;
        const origin = originOf(frame);
        if (isAllowed(origin)) continue;
        let holder: FrameRecord | undefined = frame;
        while (holder && holder !== top && !ownerOf.has(holder.id)) holder = holder.parentId === undefined ? undefined : byId.get(holder.parentId);
        const owner = holder && ownerOf.get(holder.id);
        if (!owner) return { kind: 'everywhere', origin };
        if (!found.has(owner.backendNodeId)) found.set(owner.backendNodeId, { origin, ownerId: owner.backendNodeId, quad: owner.quad });
    }
    for (const owner of owners) {
        if (!byId.has(owner.frameId) && !found.has(owner.backendNodeId)) found.set(owner.backendNodeId, { origin: null, ownerId: owner.backendNodeId, quad: owner.quad });
    }
    return { kind: 'frames', frames: [...found.values()] };
}

function inQuad(quad: Quad, point: { x: number; y: number }) {
    const corners = [0, 1, 2, 3].map(index => ({ x: quad[index * 2] ?? 0, y: quad[index * 2 + 1] ?? 0 }));
    const sides = corners.map((corner, index) => {
        const next = corners[(index + 1) % 4]!;
        return (next.x - corner.x) * (point.y - corner.y) - (next.y - corner.y) * (point.x - corner.x);
    });
    return sides.every(side => side >= 0) || sides.every(side => side <= 0);
}

export function blockerAt(blocked: Blocked, point: { x: number; y: number }): { origin: string | null } | undefined {
    if (blocked.kind === 'everywhere') return { origin: blocked.origin };
    const frame = blocked.frames.find(candidate => candidate.quad && inQuad(candidate.quad, point));
    return frame && { origin: frame.origin };
}

function inside(node: DomNode): DomNode[] {
    return [...node.children ?? [], ...node.shadowRoots ?? [], ...node.contentDocument ? [node.contentDocument] : []];
}

function findNode(node: DomNode, backendNodeId: number): DomNode | undefined {
    if (node.backendNodeId === backendNodeId) return node;
    for (const child of inside(node)) {
        const found = findNode(child, backendNodeId);
        if (found) return found;
    }
    return undefined;
}

/** Whether keys would reach a blocked frame: the element the top page reports as focused is, or holds, one. */
export function focusBlocker(blocked: Blocked, root: DomNode, activeId: number | null): { origin: string | null } | undefined {
    if (blocked.kind === 'everywhere') return { origin: blocked.origin };
    if (activeId === null) return undefined;
    const active = findNode(root, activeId);
    if (!active) return { origin: null };
    if ((active.nodeName === 'BODY' || active.nodeName === 'HTML') && !active.shadowRoots?.length) return undefined;
    const frame = blocked.frames.find(candidate => findNode(active, candidate.ownerId));
    return frame && { origin: frame.origin };
}

/** The axis-aligned box around a quad. */
export function quadBox(quad: Quad): Box {
    const xs = [quad[0], quad[2], quad[4], quad[6]].map(value => value ?? 0);
    const ys = [quad[1], quad[3], quad[5], quad[7]].map(value => value ?? 0);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

interface CdpFrameTree {
    frame: { id: string; parentId?: string; url: string };
    childFrames?: CdpFrameTree[];
}

interface Scan {
    blocked: Blocked;
    root: DomNode;
    mainFrameId: string;
}

const ELEMENT_NODE = 1;
const UNKNOWN_SITE = 'a site Switchyard cannot tell';

function flatten(tree: CdpFrameTree): FrameRecord[] {
    return [{ id: tree.frame.id, url: tree.frame.url, ...tree.frame.parentId ? { parentId: tree.frame.parentId } : {} }, ...(tree.childFrames ?? []).flatMap(flatten)];
}

function frameOwners(node: DomNode): { frameId: string; backendNodeId: number }[] {
    const own = node.nodeType === ELEMENT_NODE && node.frameId ? [{ frameId: node.frameId, backendNodeId: node.backendNodeId }] : [];
    return [...own, ...inside(node).flatMap(frameOwners)];
}

async function scan(tabId: number, allowed: (origin: string) => boolean): Promise<Scan> {
    const { frameTree } = await cdp<{ frameTree: CdpFrameTree }>(tabId, 'Page.getFrameTree');
    const { root } = await cdp<{ root: DomNode }>(tabId, 'DOM.getDocument', { depth: -1, pierce: true });
    const owners = await Promise.all(frameOwners(root).map(async owner => ({
        ...owner,
        quad: await cdp<{ model: { border: number[] } }>(tabId, 'DOM.getBoxModel', { backendNodeId: owner.backendNodeId }).then(box => box.model.border, () => null),
    })));
    return { blocked: blockedFrames(flatten(frameTree), owners, allowed), root, mainFrameId: frameTree.frame.id };
}

/** Re-reads the tab and maps the frames on sites that are not approved; undefined when every site counts as approved. */
async function scanFor(grant: SiteGrant) {
    await currentTab(grant);
    const allowed = await frameAllowance(grant);
    if (!allowed) return undefined;
    try {
        return await scan(grant.tabId, allowed);
    } catch {
        throw new ToolError('Switchyard could not check the embedded frames of the page, so it did nothing. Try again.');
    }
}

function refusal(where: string, origin: string | null) {
    return new ToolError(`${where} is inside an embedded frame from ${origin ?? UNKNOWN_SITE}, which is not approved. Switchyard sends no input into it; to work there, open that page in a tab with navigate.`);
}

/** Fails unless the tab is still on the granted site and no frame on a site that is not approved covers the point. */
export async function ensurePointFree(grant: SiteGrant, point: { x: number; y: number }) {
    const found = await scanFor(grant);
    const blocker = found && blockerAt(found.blocked, point);
    if (blocker) throw refusal(`The point (${Math.round(point.x)}, ${Math.round(point.y)})`, blocker.origin);
}

async function focusedNode(tabId: number, frameId: string) {
    const { executionContextId } = await cdp<{ executionContextId: number }>(tabId, 'Page.createIsolatedWorld', { frameId, worldName: 'switchyard' });
    const { result } = await cdp<{ result: { objectId?: string } }>(tabId, 'Runtime.evaluate', { expression: 'document.activeElement', contextId: executionContextId });
    if (!result.objectId) return null;
    const { node } = await cdp<{ node: { backendNodeId: number } }>(tabId, 'DOM.describeNode', { objectId: result.objectId });
    await cdp(tabId, 'Runtime.releaseObject', { objectId: result.objectId }).catch(() => undefined);
    return node.backendNodeId;
}

/** Fails unless the tab is still on the granted site and the focus is not in a frame on a site that is not approved. */
export async function ensureFocusFree(grant: SiteGrant) {
    const found = await scanFor(grant);
    if (!found) return;
    const active = await focusedNode(grant.tabId, found.mainFrameId).catch(() => {
        throw new ToolError('Switchyard could not tell which element has the focus, so it typed nothing. Click the field first.');
    });
    const blocker = focusBlocker(found.blocked, found.root, active);
    if (blocker) throw refusal('The focused element', blocker.origin);
}

/** The areas of the viewport to paint over in a screenshot, with the sites they belong to. */
export async function blockedAreas(grant: SiteGrant, viewport: { width: number; height: number }) {
    const found = await scanFor(grant);
    if (!found) return [];
    if (found.blocked.kind === 'everywhere') return [{ origin: found.blocked.origin ?? UNKNOWN_SITE, box: { x: 0, y: 0, ...viewport } }];
    return found.blocked.frames.flatMap(frame => frame.quad ? [{ origin: frame.origin ?? UNKNOWN_SITE, box: quadBox(frame.quad) }] : []);
}
