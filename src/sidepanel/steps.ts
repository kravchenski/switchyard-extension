type Parsed = Record<string, unknown>;

const COMPUTER_VERBS: Record<string, string> = {
    left_click: 'Clicked', right_click: 'Right-clicked', double_click: 'Double-clicked', triple_click: 'Triple-clicked',
    type: 'Typed', key: 'Pressed', scroll: 'Scrolled', scroll_to: 'Scrolled', hover: 'Hovered',
    left_click_drag: 'Dragged', screenshot: 'Captured page', zoom: 'Zoomed in', wait: 'Waited',
};

const TOOL_VERBS: Record<string, string> = {
    navigate: 'Opened', read_page: 'Read page', find: 'Found', get_page_text: 'Read text',
    tabs_context: 'Checked tabs', tabs_create: 'Opened new tab', tabs_close: 'Closed tabs', form_input: 'Filled in a field',
    browser_batch: 'Ran', web_search: 'Searched the web', upload_file: 'Uploaded', create_file: 'Created', ask_user: 'Asked', use_skill: 'Used skill',
};

const WEB_VERBS = new Set(['Searched the web', 'Read']);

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

function joined(verb: string, detail: string | undefined) {
    return detail ? `${verb}  ${detail}` : verb;
}

function plural(count: number, noun: string) {
    return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function text(value: unknown) {
    return typeof value === 'string' && value ? value : undefined;
}

function computerDetail(args: Parsed) {
    if (args.action === 'wait') return typeof args.duration === 'number' ? plural(args.duration, 'second') : undefined;
    if (args.action === 'scroll') return text(args.scroll_direction);
    if (args.action === 'key') return text(args.text);
    return undefined;
}

function computerLabel(args: Parsed) {
    return joined(COMPUTER_VERBS[String(args.action)] ?? 'Computer', computerDetail(args));
}

function fileName(value: string | undefined) {
    return value?.split(/[\\/]/).pop();
}

function toolDetail(name: string, args: Parsed) {
    switch (name) {
        case 'navigate':
        case 'tabs_create':
            return text(args.url) && shortUrl(String(args.url));
        case 'find':
            return text(args.query) && `\u201c${args.query}\u201d`;
        case 'browser_batch':
            return Array.isArray(args.actions) ? plural(args.actions.length, 'action') : undefined;
        case 'upload_file':
            return fileName(text(args.filePath) ?? text(args.file));
        case 'create_file':
            return fileName(text(args.name) ?? text(args.filePath));
        case 'web_search':
            return text(args.query);
        case 'ask_user':
            return text(args.question);
        case 'use_skill':
            return text(args.name) ?? text(args.skill);
        default:
            return undefined;
    }
}

function host(value: string) {
    try {
        return new URL(value).host.replace(/^www\./, '');
    } catch {
        return value;
    }
}

function readLabel(urls: unknown) {
    const list = Array.isArray(urls) ? urls.filter((url): url is string => typeof url === 'string') : [];
    if (!list.length) return 'Read';
    return joined('Read', list.length === 1 ? host(list[0]!) : `${list.length} pages`);
}

function toolLabel(name: string, args: Parsed) {
    if (name === 'navigate' && (args.url === 'back' || args.url === 'forward')) return `Went ${args.url}`;
    if (name === 'web_fetch') return readLabel(args.urls);
    return joined(TOOL_VERBS[name] ?? sentence(name), toolDetail(name, args));
}

function summaryLabel(summary: string) {
    const [first = '', ...rest] = summary.trim().split(/\s+/);
    return joined(first, rest.join(' '));
}

function parse(args: string): Parsed | undefined {
    try {
        const value = JSON.parse(args);
        return value && typeof value === 'object' ? value as Parsed : undefined;
    } catch {
        return undefined;
    }
}

export function stepLabel(name: string, args: string) {
    const parsed = parse(args);
    if (!parsed) return sentence(name);
    if (typeof parsed.action_summary === 'string' && parsed.action_summary.trim()) return summaryLabel(parsed.action_summary);
    return name === 'computer' ? computerLabel(parsed) : toolLabel(name, parsed);
}

export function stepsTitle(verbs: string[]) {
    const what = verbs.length && verbs.every(verb => WEB_VERBS.has(verb)) ? 'Searched the web' : 'Used the browser';
    return `${what} (${plural(verbs.length, 'action')})`;
}
