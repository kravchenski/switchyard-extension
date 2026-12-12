export type FrameQuery = { kind: 'point'; x: number; y: number } | { kind: 'focus' } | { kind: 'visible' };

/** An iframe, frame, embed or object whose document the top page cannot open, so its site may differ. origin is null when it cannot be told. */
export interface FrameBox {
    tag: string;
    origin: string | null;
    x: number;
    y: number;
    width: number;
    height: number;
}

/** Runs in the page: the cross-origin embedded frames under a point, holding the focus, or visible in the viewport. */
export function embeddedFrames(query: FrameQuery): FrameBox[] {
    const MAX_DEPTH = 10;
    const isEmbed = (element: Element | null): element is HTMLElement => !!element && ['IFRAME', 'FRAME', 'EMBED', 'OBJECT'].includes(element.tagName);
    const openDocument = (element: HTMLElement) => {
        try {
            return (element as HTMLIFrameElement).contentDocument ?? null;
        } catch {
            return null;
        }
    };
    const originOf = (element: HTMLElement, base: string) => {
        const source = element.getAttribute(element.tagName === 'OBJECT' ? 'data' : 'src');
        if (!source || element.hasAttribute('srcdoc')) return null;
        try {
            const url = new URL(source, base);
            return /^https?:$/.test(url.protocol) ? url.origin : null;
        } catch {
            return null;
        }
    };
    const offsetOf = (element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        return { x: box.left + element.clientLeft, y: box.top + element.clientTop };
    };
    const boxOf = (element: HTMLElement, base: string, offset: { x: number; y: number }): FrameBox => {
        const box = element.getBoundingClientRect();
        return { tag: element.tagName.toLowerCase(), origin: originOf(element, base), x: box.left + offset.x, y: box.top + offset.y, width: box.width, height: box.height };
    };
    const deepest = (root: Document | ShadowRoot, pick: (root: Document | ShadowRoot) => Element | null) => {
        let element = pick(root);
        for (let depth = 0; element?.shadowRoot && depth < MAX_DEPTH; depth++) {
            const inner = pick(element.shadowRoot);
            if (!inner || inner === element) break;
            element = inner;
        }
        return element;
    };
    const single = (pick: (root: Document | ShadowRoot, offset: { x: number; y: number }) => Element | null) => {
        let doc = document;
        let offset = { x: 0, y: 0 };
        for (let depth = 0; depth < MAX_DEPTH; depth++) {
            const element = deepest(doc, root => pick(root, offset));
            if (!isEmbed(element)) return [];
            const inner = openDocument(element);
            if (!inner) return [boxOf(element, doc.location.href, offset)];
            const shift = offsetOf(element);
            offset = { x: offset.x + shift.x, y: offset.y + shift.y };
            doc = inner;
        }
        return [];
    };
    const elementsIn = (root: Document | ShadowRoot): Element[] => [...root.querySelectorAll('*')].flatMap(element => element.shadowRoot ? [element, ...elementsIn(element.shadowRoot)] : [element]);
    const visible = (doc: Document, offset: { x: number; y: number }, depth: number): FrameBox[] => elementsIn(doc).filter(isEmbed).flatMap((element) => {
        const box = boxOf(element, doc.location.href, offset);
        const shown = box.width > 0 && box.height > 0 && box.x < innerWidth && box.y < innerHeight && box.x + box.width > 0 && box.y + box.height > 0
            && getComputedStyle(element).visibility !== 'hidden';
        if (!shown) return [];
        const inner = openDocument(element);
        if (!inner) return [box];
        const shift = offsetOf(element);
        return depth < MAX_DEPTH ? visible(inner, { x: offset.x + shift.x, y: offset.y + shift.y }, depth + 1) : [];
    });
    if (query.kind === 'point') return single((root, offset) => root.elementFromPoint(query.x - offset.x, query.y - offset.y));
    if (query.kind === 'focus') return single(root => root.activeElement);
    return visible(document, { x: 0, y: 0 }, 0);
}
