import { classes, cleanText, descendants, findFirst, hasClass, isNode, type PageDocument, type PageNode } from '../content/page-tree.ts';

export type Recency = 'day' | 'week' | 'month' | 'year';
export type EngineName = 'google' | 'duckduckgo' | 'bing';
export type Blocked = 'consent' | 'captcha' | 'javascript';

export interface SearchRequest {
    query: string;
    maxResults: number;
    site?: string;
    recency?: Recency;
}

export interface SearchResult {
    title: string;
    url: string;
    snippet: string;
    site: string;
}

export interface ParsedPage {
    results: SearchResult[];
    blocked?: Blocked;
}

export interface EngineRequest {
    url: string;
    form?: Record<string, string>;
}

export interface Engine {
    name: EngineName;
    request(request: SearchRequest, now?: number): EngineRequest;
    parse(page: PageDocument): ParsedPage;
}

interface Candidate {
    title: string;
    href: string;
    snippet: string;
}

const DAY_MS = 86_400_000;

function fullQuery({ query, site }: SearchRequest) {
    const domain = site?.trim().replace(/^[a-z]+:\/\//i, '').replace(/\/+$/, '');
    return domain ? `${query.trim()} site:${domain}` : query.trim();
}

function defined(params: Record<string, string | undefined>) {
    return Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function searchUrl(base: string, params: Record<string, string | undefined>): EngineRequest {
    const url = new URL(base);
    for (const [key, value] of Object.entries(defined(params))) url.searchParams.set(key, value);
    return { url: url.href };
}

function parsedUrl(href: string) {
    try {
        return new URL(href);
    } catch {
        return undefined;
    }
}

function hostMatches(host: string, pattern: RegExp) {
    return pattern.test(host.toLowerCase());
}

function finish(candidates: Candidate[], unwrap: (url: URL) => string | undefined, engineHost: RegExp): SearchResult[] {
    const seen = new Set<string>();
    const results: SearchResult[] = [];
    for (const candidate of candidates) {
        const link = parsedUrl(candidate.href);
        const target = link && parsedUrl(unwrap(link) ?? link.href);
        if (!target || !/^https?:$/.test(target.protocol) || hostMatches(target.hostname, engineHost)) continue;
        target.hash = '';
        if (seen.has(target.href) || !candidate.title) continue;
        seen.add(target.href);
        results.push({ title: candidate.title, url: target.href, snippet: candidate.snippet.replace(/\s*Read more$/, ''), site: target.hostname.replace(/^www\./, '') });
    }
    return results;
}

function outcome(results: SearchResult[], blocked: Blocked | undefined): ParsedPage {
    return results.length || !blocked ? { results } : { results, blocked };
}

function byId(root: PageNode, id: string) {
    return findFirst(root, node => node.attrs.id === id);
}

function pageText(page: PageDocument) {
    return cleanText(page.root);
}

const GOOGLE_HOSTS = /(^|\.)(google\.[a-z.]+|googleusercontent\.com|gstatic\.com|googleadservices\.com|doubleclick\.net)$/;
const GOOGLE_SKIPPED_SECTIONS = new Set(['people also ask', 'videos', 'short videos', 'images', 'related searches', 'people also search for', 'sponsored', 'ads', 'top stories']);
const GOOGLE_SKIPPED_TAGS = new Set(['g-scrolling-carousel', 'video-voyager', 'g-section-with-header', 'g-accordion-expander', 'g-inner-card']);
const GOOGLE_SKIPPED_CLASSES = new Set(['related-question-pair', 'uEierd', 'commercial-unit-desktop-top', 'cu-container']);
const GOOGLE_SKIPPED_IDS = new Set(['tads', 'tadsb', 'bottomads', 'botstuff']);
const GOOGLE_BLOCKS = new Set(['g', 'MjjYud', 'tF2Cxc']);
const GOOGLE_SNIPPETS = new Set(['VwiC3b', 'IsZvec', 'lEBKkf']);

function isHeading(node: PageNode) {
    return node.tag === 'h2' || node.attrs.role === 'heading';
}

function isSkippedSection(node: PageNode) {
    return [node, ...descendants(node)].some(candidate => isHeading(candidate) && GOOGLE_SKIPPED_SECTIONS.has(cleanText(candidate).toLowerCase()));
}

function isSkippedGoogleNode(node: PageNode) {
    return GOOGLE_SKIPPED_TAGS.has(node.tag)
        || GOOGLE_SKIPPED_IDS.has(node.attrs.id ?? '')
        || node.attrs['data-text-ad'] !== undefined
        || node.attrs['data-initq'] !== undefined
        || classes(node).some(name => GOOGLE_SKIPPED_CLASSES.has(name));
}

function contains(node: PageNode, target: PageNode) {
    return node === target || [...descendants(node)].includes(target);
}

function googleSnippet(block: PageNode, link: PageNode) {
    const marked = findFirst(block, node => classes(node).some(name => GOOGLE_SNIPPETS.has(name)) || node.attrs['data-sncf'] !== undefined);
    if (marked) return cleanText(marked);
    const texts = [...descendants(block)]
        .filter(node => !contains(node, link) && !contains(link, node) && node.tag !== 'cite')
        .map(cleanText)
        .sort((a, b) => b.length - a.length);
    return texts[0] ?? '';
}

function collectGoogle(node: PageNode, ancestors: PageNode[], out: Candidate[]) {
    if (isSkippedGoogleNode(node)) return;
    const title = node.tag === 'a' && node.attrs.href ? findFirst(node, child => child.tag === 'h3') : undefined;
    if (title) {
        const block = [...ancestors].reverse().find(ancestor => classes(ancestor).some(name => GOOGLE_BLOCKS.has(name))) ?? ancestors[ancestors.length - 1] ?? node;
        out.push({ title: cleanText(title), href: node.attrs.href!, snippet: googleSnippet(block, node) });
        return;
    }
    for (const child of node.children) if (isNode(child)) collectGoogle(child, [...ancestors, node], out);
}

function topBlocks(scope: PageNode) {
    let current = scope;
    for (;;) {
        const elements = current.children.filter(isNode);
        const only = elements.length === 1 ? elements[0]! : undefined;
        if (!only || only.tag === 'a' || classes(only).some(name => GOOGLE_BLOCKS.has(name))) return elements;
        current = only;
    }
}

const google: Engine = {
    name: 'google',
    request(request) {
        return searchUrl('https://www.google.com/search', {
            q: fullQuery(request),
            num: String(request.maxResults),
            hl: 'en',
            tbs: request.recency ? `qdr:${request.recency[0]}` : undefined,
        });
    },
    parse(page) {
        const scope = byId(page.root, 'rso') ?? byId(page.root, 'search') ?? page.root;
        const candidates: Candidate[] = [];
        for (const block of topBlocks(scope)) {
            if (!isSkippedSection(block)) collectGoogle(block, [scope], candidates);
        }
        const results = finish(candidates, url => hostMatches(url.hostname, GOOGLE_HOSTS) && url.pathname === '/url' ? url.searchParams.get('q') ?? url.searchParams.get('url') ?? undefined : undefined, GOOGLE_HOSTS);
        const url = parsedUrl(page.url);
        const text = pageText(page);
        const consent = url?.hostname.startsWith('consent.') || /before you continue to google/i.test(text) || !!findFirst(page.root, node => (node.attrs.action ?? '').includes('consent.google'));
        const captcha = url?.pathname.startsWith('/sorry') || /unusual traffic/i.test(text) || !!byId(page.root, 'captcha-form');
        return outcome(results, consent ? 'consent' : captcha ? 'captcha' : undefined);
    },
};

const DUCK_HOSTS = /(^|\.)duckduckgo\.com$/;

const duckduckgo: Engine = {
    name: 'duckduckgo',
    request(request) {
        return { url: 'https://html.duckduckgo.com/html/', form: defined({ q: fullQuery(request), df: request.recency?.[0] }) };
    },
    parse(page) {
        const candidates: Candidate[] = [];
        for (const node of descendants(page.root)) {
            if (!hasClass(node, 'result') || hasClass(node, 'result--ad')) continue;
            const link = findFirst(node, child => hasClass(child, 'result__a'));
            const snippet = findFirst(node, child => hasClass(child, 'result__snippet'));
            if (link?.attrs.href) candidates.push({ title: cleanText(link), href: link.attrs.href, snippet: snippet ? cleanText(snippet) : '' });
        }
        const results = finish(candidates, url => hostMatches(url.hostname, DUCK_HOSTS) && url.pathname === '/l/' ? url.searchParams.get('uddg') ?? undefined : undefined, DUCK_HOSTS);
        const challenge = !!byId(page.root, 'challenge-form')
            || !!findFirst(page.root, node => classes(node).some(name => name.startsWith('anomaly-modal')))
            || /bots use duckduckgo too/i.test(pageText(page));
        return outcome(results, challenge ? 'captcha' : undefined);
    },
};

const BING_HOSTS = /(^|\.)bing\.com$/;
const BING_RECENCY: Record<Exclude<Recency, 'year'>, string> = { day: 'ez1', week: 'ez2', month: 'ez3' };

function bingTarget(url: URL) {
    if (!hostMatches(url.hostname, BING_HOSTS) || url.pathname !== '/ck/a') return undefined;
    const encoded = url.searchParams.get('u');
    if (!encoded?.startsWith('a1')) return undefined;
    try {
        const base64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/');
        return atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='));
    } catch {
        return undefined;
    }
}

function bingFilter(recency: Recency | undefined, now: number) {
    if (!recency) return undefined;
    if (recency !== 'year') return `ex1:"${BING_RECENCY[recency]}"`;
    const today = Math.floor(now / DAY_MS);
    return `ex1:"ez5_${today - 365}_${today}"`;
}

const bing: Engine = {
    name: 'bing',
    request(request, now = Date.now()) {
        return searchUrl('https://www.bing.com/search', {
            q: fullQuery(request),
            count: String(request.maxResults),
            filters: bingFilter(request.recency, now),
        });
    },
    parse(page) {
        const candidates: Candidate[] = [];
        for (const node of descendants(page.root)) {
            if (!hasClass(node, 'b_algo') || hasClass(node, 'b_ad')) continue;
            const heading = findFirst(node, child => child.tag === 'h2');
            const link = heading && findFirst(heading, child => child.tag === 'a');
            const snippet = findFirst(node, child => child.tag === 'p' || classes(child).some(name => name.startsWith('b_lineclamp')));
            if (link?.attrs.href) candidates.push({ title: cleanText(link), href: link.attrs.href, snippet: snippet ? cleanText(snippet) : '' });
        }
        const results = finish(candidates, bingTarget, BING_HOSTS);
        const text = pageText(page);
        const captcha = !!byId(page.root, 'b_captcha') || /solve the challenge|verify you are human/i.test(text);
        const consent = !!byId(page.root, 'bnp_container') || !!byId(page.root, 'consent-banner');
        return outcome(results, captcha ? 'captcha' : consent ? 'consent' : undefined);
    },
};

export const ENGINES: readonly Engine[] = [google, duckduckgo, bing];

const JAVASCRIPT_NOTICE = /<noscript[^>]*>[\s\S]{0,2000}?(\/enablejs|enable javascript|turn on javascript|javascript is (?:disabled|required))/i;

function needsJavaScript(page: PageDocument, html: string) {
    return !!parsedUrl(page.url)?.pathname.includes('/enablejs') || JAVASCRIPT_NOTICE.test(html);
}

export function readResults(engine: Engine, page: PageDocument, html: string): ParsedPage {
    const parsed = engine.parse(page);
    if (parsed.results.length || parsed.blocked || !needsJavaScript(page, html)) return parsed;
    return { results: [], blocked: 'javascript' };
}
