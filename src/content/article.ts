import { classes, cleanText, descendants, findFirst, isNode, textOf, type PageChild, type PageDocument, type PageNode } from './page-tree.ts';

export interface Article {
    title: string;
    url: string;
    byline?: string;
    published?: string;
    text: string;
    length: number;
}

const DROPPED_TAGS = new Set(['nav', 'aside', 'footer', 'form', 'dialog', 'menu', 'option']);
const DROPPED_ROLES = new Set(['navigation', 'banner', 'contentinfo', 'complementary', 'dialog', 'alertdialog', 'search', 'menu', 'menubar', 'toolbar']);
const NOISE = new Set(['cookie', 'cookies', 'consent', 'gdpr', 'banner', 'ad', 'ads', 'advert', 'advertisement', 'sponsor', 'sponsored', 'promo', 'newsletter', 'subscribe', 'share', 'sharing', 'social', 'related', 'recommended', 'comments', 'popup', 'modal', 'overlay', 'sidebar', 'breadcrumb', 'breadcrumbs', 'nav', 'navbar', 'menu', 'footer', 'masthead', 'outbrain', 'taboola', 'toolbar', 'sr', 'skip', 'dropdown']);
const KEEP = new Set(['article', 'body', 'content', 'main', 'post', 'entry', 'story', 'text', 'prose']);
const BLOCKS = new Set(['address', 'article', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul']);
const PARAGRAPHS = new Set(['p', 'pre', 'td', 'blockquote', 'dd']);
const BYLINE_META = ['author', 'article:author', 'parsely-author', 'dc.creator', 'byl'];
const PUBLISHED_META = ['article:published_time', 'datepublished', 'date', 'pubdate', 'publishdate', 'dc.date', 'og:published_time'];

function isContent(node: PageNode) {
    return node.tag === 'article' || node.tag === 'main' || node.attrs.role === 'main' || node.attrs.itemprop === 'articleBody';
}

function isNoise(node: PageNode, insideContent: boolean) {
    if (DROPPED_TAGS.has(node.tag) || DROPPED_ROLES.has(node.attrs.role ?? '')) return true;
    if (node.tag === 'header' && !insideContent) return true;
    const tokens = `${node.attrs.id ?? ''} ${classes(node).join(' ')}`.toLowerCase().split(/[^a-z0-9]+/);
    return tokens.some(token => NOISE.has(token)) && !tokens.some(token => KEEP.has(token));
}

function prune(node: PageNode, insideContent: boolean): PageNode {
    const inside = insideContent || isContent(node);
    const children = node.children.flatMap((child): PageChild[] => {
        if (!isNode(child)) return [child];
        return isNoise(child, inside) ? [] : [prune(child, inside)];
    });
    return { ...node, children };
}

function textLength(node: PageNode) {
    return cleanText(node).length;
}

function linkDensity(node: PageNode) {
    const total = textLength(node);
    if (!total) return 1;
    let links = 0;
    for (const link of descendants(node)) if (link.tag === 'a') links += textLength(link);
    return Math.min(1, links / total);
}

function isParagraph(node: PageNode) {
    if (PARAGRAPHS.has(node.tag)) return true;
    return node.tag === 'div' && !node.children.some(child => isNode(child) && BLOCKS.has(child.tag));
}

function scoreParagraphs(node: PageNode, ancestors: PageNode[], scores: Map<PageNode, number>) {
    if (isParagraph(node)) {
        const content = cleanText(node);
        if (content.length >= 25) {
            const score = 1 + content.split(',').length + Math.min(3, Math.floor(content.length / 100));
            const [parent, grandparent] = [ancestors[ancestors.length - 1], ancestors[ancestors.length - 2]];
            if (parent) scores.set(parent, (scores.get(parent) ?? 0) + score);
            if (grandparent) scores.set(grandparent, (scores.get(grandparent) ?? 0) + score / 2);
        }
    }
    for (const child of node.children) if (isNode(child)) scoreParagraphs(child, [...ancestors, node], scores);
}

function densest(root: PageNode) {
    const scores = new Map<PageNode, number>();
    scoreParagraphs(root, [], scores);
    let best = root;
    let bestScore = 0;
    for (const [node, score] of scores) {
        const weighted = score * (1 - linkDensity(node));
        if (weighted > bestScore) [best, bestScore] = [node, weighted];
    }
    return best;
}

function semanticRoot(root: PageNode) {
    const all = [...descendants(root)];
    const body = all.find(node => node.attrs.itemprop === 'articleBody');
    if (body) return body;
    const articles = all.filter(node => node.tag === 'article').sort((a, b) => textLength(b) - textLength(a));
    return articles[0] ?? all.find(node => node.tag === 'main' || node.attrs.role === 'main');
}

function contentRoot(root: PageNode) {
    const semantic = semanticRoot(root);
    if (semantic && textLength(semantic) * 4 >= textLength(root)) return semantic;
    const best = densest(root);
    return textLength(best) * 3 >= textLength(root) ? best : root;
}

function hasBlocks(node: PageNode): boolean {
    return node.children.some(child => isNode(child) && (BLOCKS.has(child.tag) || hasBlocks(child)));
}

function render(node: PageNode, out: string[]) {
    const heading = /^h([1-6])$/.exec(node.tag);
    if (heading) {
        const line = cleanText(node);
        if (line) out.push(`${'#'.repeat(Number(heading[1]))} ${line}`);
        return;
    }
    if (node.tag === 'tr') {
        const line = node.children.filter(isNode).map(cleanText).filter(Boolean).join(' | ');
        if (line) out.push(line);
        return;
    }
    const start = out.length;
    let buffer = '';
    const flush = () => {
        const line = buffer.replace(/\s+/g, ' ').trim();
        if (line) out.push(line);
        buffer = '';
    };
    for (const child of node.children) {
        if (isNode(child) && (BLOCKS.has(child.tag) || hasBlocks(child))) {
            flush();
            render(child, out);
        } else {
            buffer += textOf(child);
        }
    }
    flush();
    if (node.tag === 'li' && out.length > start) out[start] = `- ${out[start]}`;
}

function firstMeta(meta: Record<string, string>, keys: string[]) {
    return keys.map(key => meta[key]).find(value => value && !/^https?:\/\//.test(value));
}

function bylineIn(node: PageNode) {
    const found = findFirst(node, candidate =>
        candidate.attrs.rel === 'author' || candidate.attrs.itemprop === 'author' || classes(candidate).some(name => /^(byline|author)$/i.test(name)));
    const value = found && cleanText(found);
    return value && value.length <= 100 ? value : undefined;
}

export function extractArticle(page: PageDocument): Article {
    const pruned = prune(page.root, isContent(page.root));
    const root = contentRoot(pruned);
    const lines: string[] = [];
    render(root, lines);
    const text = lines.join('\n');
    const heading = findFirst(root, node => node.tag === 'h1');
    const title = page.meta['og:title'] ?? (heading && cleanText(heading)) ?? page.title;
    const byline = firstMeta(page.meta, BYLINE_META) ?? bylineIn(root) ?? bylineIn(pruned);
    const time = findFirst(root, node => node.tag === 'time' && !!node.attrs.datetime) ?? findFirst(pruned, node => node.tag === 'time' && !!node.attrs.datetime);
    const published = firstMeta(page.meta, PUBLISHED_META) ?? time?.attrs.datetime;
    return {
        title: title || page.title,
        url: page.url,
        ...(byline ? { byline } : {}),
        ...(published ? { published } : {}),
        text,
        length: text.length,
    };
}
