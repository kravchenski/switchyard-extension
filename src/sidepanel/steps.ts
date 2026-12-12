type Parsed = Record<string, unknown>;

const TELLING_ARGS = ['url', 'text', 'query', 'filePath', 'file', 'name', 'question', 'skill', 'ref'];

const COMPUTER_VERBS: Record<string, string> = {
    left_click: 'Click', right_click: 'Right-click', double_click: 'Double-click', triple_click: 'Triple-click',
    type: 'Type', key: 'Press', scroll: 'Scroll', scroll_to: 'Scroll to', hover: 'Hover',
    left_click_drag: 'Drag', screenshot: 'Screenshot', zoom: 'Zoom', wait: 'Wait',
};

const BARE_ACTIONS = new Set(['left_click_drag', 'zoom', 'screenshot']);

const TOOL_VERBS: Record<string, string> = {
    navigate: 'Open', read_page: 'Read page', find: 'Find', get_page_text: 'Read text',
    tabs_context: 'Check tabs', tabs_create: 'New tab', tabs_close: 'Close tabs', form_input: 'Set',
    browser_batch: 'Run', upload_file: 'Upload', create_file: 'Create file', ask_user: 'Ask', use_skill: 'Use skill',
};

const QUIET_TOOLS = new Set(['read_page', 'get_page_text', 'tabs_context', 'tabs_close']);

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

function computerDetail(args: Parsed) {
    if (args.action === 'wait') return typeof args.duration === 'number' ? `${args.duration} s` : undefined;
    if (args.action === 'scroll') return typeof args.scroll_direction === 'string' ? args.scroll_direction : undefined;
    if (typeof args.text === 'string') return args.text;
    if (typeof args.ref === 'string') return args.ref;
    return Array.isArray(args.coordinate) ? args.coordinate.join(', ') : undefined;
}

function computerLabel(args: Parsed) {
    const verb = COMPUTER_VERBS[String(args.action)] ?? 'Computer';
    return BARE_ACTIONS.has(String(args.action)) ? verb : joined(verb, computerDetail(args));
}

function toolDetail(name: string, args: Parsed) {
    if (QUIET_TOOLS.has(name)) return undefined;
    if (name === 'form_input') return typeof args.ref === 'string' ? args.ref : undefined;
    if (name === 'browser_batch') return Array.isArray(args.actions) ? `${args.actions.length} actions` : undefined;
    const key = TELLING_ARGS.find(key => typeof args[key] === 'string' && args[key]);
    if (!key) return undefined;
    const value = String(args[key]);
    return key === 'url' ? shortUrl(value) : value;
}

function toolLabel(name: string, args: Parsed) {
    if (name === 'navigate' && (args.url === 'back' || args.url === 'forward')) return `Go ${args.url}`;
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
    const unique = [...new Set(verbs.map(verb => verb.toLowerCase()))];
    return `${sentence(unique.join(', '))} · ${verbs.length} steps`;
}
