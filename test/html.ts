import type { PageChild, PageDocument, PageNode } from '../src/content/page-tree.ts';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const SKIPPED = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'img', 'input', 'button', 'iframe']);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decode(value: string) {
    return value.replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole);
}

function parseAttrs(source: string) {
    const attrs: Record<string, string> = {};
    for (const match of source.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        attrs[match[1]!.toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? '');
    }
    return attrs;
}

function hidden(attrs: Record<string, string>) {
    return 'hidden' in attrs || attrs['aria-hidden'] === 'true' || /display:\s*none|visibility:\s*hidden/.test(attrs.style ?? '');
}

function resolve(href: string, base: string) {
    try {
        return new URL(href, base).href;
    } catch {
        return href;
    }
}

export function parseHtml(html: string, url = 'https://example.com/'): PageDocument {
    const root: PageNode = { tag: 'body', attrs: {}, children: [] };
    const stack: { node: PageNode; dropped: boolean }[] = [{ node: root, dropped: false }];
    const meta: Record<string, string> = {};
    let title = '';
    let inTitle = false;
    for (const token of html.matchAll(/<!--[\s\S]*?-->|<\/?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g)) {
        const top = stack[stack.length - 1]!;
        if (token[0].startsWith('<!--')) continue;
        if (token[3] !== undefined) {
            const value = decode(token[3]).replace(/\s+/g, ' ');
            if (inTitle) title += value;
            else if (!top.dropped && (value.trim() || top.node.children.length)) top.node.children.push(value);
            continue;
        }
        const tag = token[1]!.toLowerCase();
        const closing = token[0].startsWith('</');
        if (tag === 'title') {
            inTitle = !closing;
            continue;
        }
        if (tag === 'html' || tag === 'body') continue;
        if (closing) {
            const index = stack.map(entry => entry.node.tag).lastIndexOf(tag);
            if (index > 0) stack.length = index;
            continue;
        }
        const attrs = parseAttrs(token[2]!);
        if (tag === 'meta') {
            const key = (attrs.property ?? attrs.name ?? attrs.itemprop ?? '').toLowerCase();
            if (key && attrs.content) meta[key] = attrs.content;
            continue;
        }
        if (attrs.href) attrs.href = resolve(attrs.href, url);
        delete attrs.style;
        const node: PageNode = { tag, attrs, children: [] };
        const dropped = top.dropped || SKIPPED.has(tag) || hidden(attrs);
        if (!dropped) top.node.children.push(node as PageChild);
        if (!VOID.has(tag) && !token[0].endsWith('/>')) stack.push({ node, dropped });
    }
    return { url, title: title.trim(), meta, root };
}
