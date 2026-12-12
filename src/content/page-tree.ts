export interface PageNode {
    tag: string;
    attrs: Record<string, string>;
    children: PageChild[];
}

export type PageChild = PageNode | string;

export interface PageDocument {
    url: string;
    title: string;
    meta: Record<string, string>;
    root: PageNode;
}

export function pageDocument(limits = { maxNodes: 40_000, maxChars: 2_000_000 }, source: Document = document, url = source.URL): PageDocument {
    const skipped = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'head', 'link', 'meta', 'img', 'picture', 'video', 'audio', 'source', 'input', 'select', 'textarea', 'button', 'math']);
    const kept = ['id', 'class', 'role', 'href', 'action', 'aria-label', 'aria-level', 'datetime', 'itemprop', 'rel', 'data-initq', 'data-text-ad', 'data-testid'];
    let nodes = 0;
    let chars = 0;
    const hidden = (element: Element) => {
        if (element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return true;
        const inline = element instanceof HTMLElement ? element.style : undefined;
        if (inline?.display === 'none' || inline?.visibility === 'hidden') return true;
        try {
            const style = getComputedStyle(element);
            return style.display === 'none' || style.visibility === 'hidden';
        } catch {
            return false;
        }
    };
    const visit = (element: Element): PageNode => {
        nodes += 1;
        const attrs: Record<string, string> = {};
        for (const name of kept) {
            const value = name === 'href' && element instanceof HTMLAnchorElement ? element.href : element.getAttribute(name);
            if (value) attrs[name] = value;
        }
        const children: PageChild[] = [];
        for (const child of element.childNodes) {
            if (nodes >= limits.maxNodes || chars >= limits.maxChars) break;
            if (child.nodeType === Node.TEXT_NODE) {
                const value = (child.nodeValue ?? '').replace(/\s+/g, ' ');
                if (value.trim() || children.length) {
                    children.push(value);
                    chars += value.length;
                }
            } else if (child instanceof Element && !skipped.has(child.localName) && !hidden(child)) {
                children.push(visit(child));
            }
        }
        return { tag: element.localName, attrs, children };
    };
    const meta: Record<string, string> = {};
    for (const element of source.querySelectorAll('meta[content]')) {
        const key = (element.getAttribute('property') ?? element.getAttribute('name') ?? element.getAttribute('itemprop') ?? '').toLowerCase();
        const content = element.getAttribute('content')?.trim();
        if (key && content && !(key in meta)) meta[key] = content;
    }
    return { url, title: source.title, meta, root: visit(source.body ?? source.documentElement) };
}

export function isNode(child: PageChild): child is PageNode {
    return typeof child !== 'string';
}

export function classes(node: PageNode) {
    return (node.attrs.class ?? '').split(/\s+/).filter(Boolean);
}

export function hasClass(node: PageNode, name: string) {
    return classes(node).includes(name);
}

export function* descendants(node: PageNode): Generator<PageNode> {
    for (const child of node.children) {
        if (!isNode(child)) continue;
        yield child;
        yield* descendants(child);
    }
}

export function findFirst(node: PageNode, match: (node: PageNode) => boolean) {
    for (const candidate of descendants(node)) if (match(candidate)) return candidate;
    return undefined;
}

export function textOf(node: PageChild): string {
    if (!isNode(node)) return node;
    if (node.tag === 'br') return ' ';
    return node.children.map(textOf).join('');
}

export function cleanText(node: PageChild) {
    return textOf(node).replace(/\s+/g, ' ').trim();
}
