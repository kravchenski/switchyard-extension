import { describe, expect, test } from 'bun:test';
import { blockedFrames, blockerAt, focusBlocker, type DomNode, type FrameRecord, type OwnerRecord } from '../src/background/frames.ts';

const approved = new Set(['https://shop.example', 'https://maps.example']);
const allowed = (origin: string) => approved.has(origin);
const main: FrameRecord = { id: 'main', url: 'https://shop.example/cart' };
const box = (x: number, y: number, width: number, height: number) => [x, y, x + width, y, x + width, y + height, x, y + height];

function owner(frameId: string, backendNodeId: number, quad: readonly number[] | null = box(0, 100, 400, 300)): OwnerRecord {
    return { frameId, backendNodeId, quad };
}

describe('which frames are blocked', () => {
    test('a frame is judged by the address Chrome reports for it, not by its src', () => {
        const frames = [main, { id: 'pay', parentId: 'main', url: 'https://bank.example/transfer' }];
        expect(blockedFrames(frames, [owner('pay', 10)], allowed)).toEqual({ kind: 'frames', frames: [{ origin: 'https://bank.example', ownerId: 10, quad: box(0, 100, 400, 300) }] });
    });

    test('frames on approved sites are not blocked', () => {
        const frames = [main, { id: 'map', parentId: 'main', url: 'https://maps.example/embed' }];
        expect(blockedFrames(frames, [owner('map', 10)], allowed)).toEqual({ kind: 'frames', frames: [] });
    });

    test('about:blank and srcdoc frames take the site of their parent', () => {
        const frames = [
            main,
            { id: 'blank', parentId: 'main', url: 'about:blank' },
            { id: 'bank', parentId: 'main', url: 'https://bank.example/' },
            { id: 'inner', parentId: 'bank', url: 'about:srcdoc' },
        ];
        const owners = [owner('blank', 10), owner('bank', 11), owner('inner', 12, box(5, 105, 10, 10))];
        const blocked = blockedFrames(frames, owners, allowed);
        expect(blocked.kind === 'frames' && blocked.frames.map(frame => [frame.ownerId, frame.origin])).toEqual([[11, 'https://bank.example'], [12, 'https://bank.example']]);
    });

    test('frames that are not on http or https are blocked', () => {
        const frames = [main, { id: 'data', parentId: 'main', url: 'data:text/html,<b>hi</b>' }];
        const blocked = blockedFrames(frames, [owner('data', 10)], allowed);
        expect(blocked.kind === 'frames' && blocked.frames.map(frame => frame.origin)).toEqual([null]);
    });

    test('a frame without a known owner is covered by the box of the nearest ancestor that has one', () => {
        const frames = [
            main,
            { id: 'ads', parentId: 'main', url: 'https://maps.example/ads' },
            { id: 'deep', parentId: 'ads', url: 'https://bank.example/' },
        ];
        const blocked = blockedFrames(frames, [owner('ads', 10)], allowed);
        expect(blocked).toEqual({ kind: 'frames', frames: [{ origin: 'https://bank.example', ownerId: 10, quad: box(0, 100, 400, 300) }] });
    });

    test('a blocked frame with no owner anywhere blocks the whole page', () => {
        const frames = [main, { id: 'lost', parentId: 'main', url: 'https://bank.example/' }];
        expect(blockedFrames(frames, [], allowed)).toEqual({ kind: 'everywhere', origin: 'https://bank.example' });
    });

    test('a frame element Chrome does not list as a frame is blocked', () => {
        const blocked = blockedFrames([main], [owner('ghost', 10)], allowed);
        expect(blocked).toEqual({ kind: 'frames', frames: [{ origin: null, ownerId: 10, quad: box(0, 100, 400, 300) }] });
    });

    test('a top page on a site that is not approved blocks everything', () => {
        expect(blockedFrames([{ id: 'main', url: 'https://bank.example/' }], [], allowed)).toEqual({ kind: 'everywhere', origin: 'https://bank.example' });
    });
});

describe('points', () => {
    const frames = [main, { id: 'pay', parentId: 'main', url: 'https://bank.example/' }];

    test('a point inside a blocked frame is blocked, one outside is not', () => {
        const blocked = blockedFrames(frames, [owner('pay', 10)], allowed);
        expect(blockerAt(blocked, { x: 40, y: 160 })).toEqual({ origin: 'https://bank.example' });
        expect(blockerAt(blocked, { x: 40, y: 50 })).toBeUndefined();
    });

    test('a rotated frame blocks its own area, not its whole bounding box', () => {
        const diamond = [50, 0, 100, 50, 50, 100, 0, 50];
        const blocked = blockedFrames(frames, [owner('pay', 10, diamond)], allowed);
        expect(blockerAt(blocked, { x: 50, y: 50 })).toEqual({ origin: 'https://bank.example' });
        expect(blockerAt(blocked, { x: 5, y: 5 })).toBeUndefined();
    });

    test('a frame that is not rendered blocks no point', () => {
        expect(blockerAt(blockedFrames(frames, [owner('pay', 10, null)], allowed), { x: 40, y: 160 })).toBeUndefined();
    });

    test('everything is blocked when a frame could not be placed', () => {
        expect(blockerAt({ kind: 'everywhere', origin: null }, { x: 1, y: 1 })).toEqual({ origin: null });
    });
});

describe('focus', () => {
    const frame = (backendNodeId: number): DomNode => ({ nodeType: 1, nodeName: 'IFRAME', backendNodeId, frameId: `f${backendNodeId}` });
    const tree = (...body: DomNode[]): DomNode => ({
        nodeType: 9, nodeName: '#document', backendNodeId: 1,
        children: [{ nodeType: 1, nodeName: 'HTML', backendNodeId: 2, children: [{ nodeType: 1, nodeName: 'BODY', backendNodeId: 3, children: body }] }],
    });
    const host: DomNode = { nodeType: 1, nodeName: 'DIV', backendNodeId: 20, shadowRoots: [{ nodeType: 11, nodeName: '#document-fragment', backendNodeId: 21, children: [frame(10)] }] };
    const input: DomNode = { nodeType: 1, nodeName: 'INPUT', backendNodeId: 30 };
    const blocked = blockedFrames([main, { id: 'f10', parentId: 'main', url: 'https://bank.example/' }], [owner('f10', 10)], allowed);

    test('focus in a blocked frame is blocked', () => {
        expect(focusBlocker(blocked, tree(frame(10), input), 10)).toEqual({ origin: 'https://bank.example' });
    });

    test('focus behind a closed shadow root that holds a blocked frame is blocked', () => {
        expect(focusBlocker(blocked, tree(host, input), 20)).toEqual({ origin: 'https://bank.example' });
    });

    test('focus on an element of the page itself is not blocked', () => {
        expect(focusBlocker(blocked, tree(frame(10), input), 30)).toBeUndefined();
        expect(focusBlocker(blocked, tree(frame(10), input), 3)).toBeUndefined();
        expect(focusBlocker(blocked, tree(frame(10), input), null)).toBeUndefined();
    });

    test('focus on a body with a shadow root that holds a blocked frame is blocked', () => {
        const page: DomNode = { ...tree(), children: [{ nodeType: 1, nodeName: 'HTML', backendNodeId: 2, children: [{ ...host, nodeName: 'BODY', backendNodeId: 3 }] }] };
        expect(focusBlocker(blocked, page, 3)).toEqual({ origin: 'https://bank.example' });
    });

    test('focus on an element that cannot be found is blocked', () => {
        expect(focusBlocker(blocked, tree(input), 99)).toEqual({ origin: null });
    });

    test('nothing can be typed when a frame could not be placed', () => {
        expect(focusBlocker({ kind: 'everywhere', origin: 'https://bank.example' }, tree(input), 30)).toEqual({ origin: 'https://bank.example' });
    });
});
