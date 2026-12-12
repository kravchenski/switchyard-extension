const TELLING_ARGS = ['url', 'text', 'query', 'keys', 'filePath', 'file', 'name', 'question', 'skill', 'ref'];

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

export function stepLabel(name: string, args: string) {
    let parsed: Record<string, unknown> = {};
    try {
        const value = JSON.parse(args);
        if (value && typeof value === 'object') parsed = value as Record<string, unknown>;
    } catch {
        parsed = {};
    }
    const key = TELLING_ARGS.find(key => typeof parsed[key] === 'string' && parsed[key]);
    if (!key) return sentence(name);
    const value = String(parsed[key]);
    return `${sentence(name)}  ${key === 'url' ? shortUrl(value) : value}`;
}

export function stepsTitle(names: string[]) {
    const unique = [...new Set(names.map(name => name.replace(/_/g, ' ')))];
    return `${sentence(unique.join(', '))} · ${names.length} steps`;
}
