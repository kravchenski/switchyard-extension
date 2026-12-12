const TELLING_ARGS = ['url', 'text', 'query', 'keys', 'filePath', 'file', 'name', 'question', 'skill', 'ref'];

const WEB_TOOLS = new Set(['web_search', 'web_fetch']);
const NAMES: Record<string, string> = { web_search: 'Searched the web' };

function sentence(name: string) {
    const words = name.replace(/_/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function shortUrl(value: string) {
    try {
        const url = new URL(value);
        return `${url.host.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname}${url.search}`;
    } catch {
        return value;
    }
}

function host(value: string) {
    try {
        return new URL(value).host.replace(/^www\./, '');
    } catch {
        return value;
    }
}

function parseArgs(args: string): Record<string, unknown> {
    try {
        const value = JSON.parse(args);
        return value && typeof value === 'object' ? value as Record<string, unknown> : {};
    } catch {
        return {};
    }
}

function readLabel(urls: unknown) {
    const list = Array.isArray(urls) ? urls.filter((url): url is string => typeof url === 'string') : [];
    if (!list.length) return 'Read';
    return `Read  ${list.length === 1 ? host(list[0]!) : `${list.length} pages`}`;
}

export function stepLabel(name: string, args: string) {
    const parsed = parseArgs(args);
    if (name === 'web_fetch') return readLabel(parsed.urls);
    const title = NAMES[name] ?? sentence(name);
    const key = TELLING_ARGS.find(key => typeof parsed[key] === 'string' && parsed[key]);
    if (!key) return title;
    const value = String(parsed[key]);
    return `${title}  ${key === 'url' ? shortUrl(value) : value}`;
}

export function stepsTitle(names: string[]) {
    if (names.length && names.every(name => WEB_TOOLS.has(name))) return `Searched the web · ${names.length} steps`;
    const unique = [...new Set(names.map(name => name.replace(/_/g, ' ')))];
    return `${sentence(unique.join(', '))} · ${names.length} steps`;
}
