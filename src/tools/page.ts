import { pageText, snapshotPage } from '../content/snapshot.ts';
import { runInTab } from '../background/scripting.ts';
import { workTab } from '../background/session.ts';
import { text, ToolError, type Tool } from './registry.ts';

const tabId = { type: 'integer', description: 'Tab id from tabs_context.' } as const;
const maxChars = { type: 'integer', minimum: 500, maximum: 500_000, description: 'Cap on returned characters (default 50000).' } as const;
const DEFAULT_MAX_CHARS = 50_000;

function header(snapshot: { url: string; title: string }, tab: number) {
    return `Tab ${tab}: ${snapshot.title}\n${snapshot.url}`;
}

export const readPage: Tool = {
    name: 'read_page',
    description: 'Read the page as an accessibility-style outline: roles, names, values and states, with refs like ref_12 that computer, form_input and upload_file accept. filter "interactive" keeps only controls; depth limits nesting; ref_id reads just the part of the page under one ref. Refs stay stable while the element exists.',
    inputSchema: {
        type: 'object',
        properties: {
            tabId,
            filter: { type: 'string', enum: ['interactive', 'all'], description: 'all (default) includes text and landmarks; interactive lists controls only.' },
            depth: { type: 'integer', minimum: 1, maximum: 100, description: 'How deep to nest (default 15).' },
            ref_id: { type: 'string', description: 'Read only the element with this ref and what is inside it.' },
            max_chars: maxChars,
        },
        required: ['tabId'],
    },
    async run(args, context) {
        const tab = await workTab(args.tabId as number, context);
        const rootRef = args.ref_id as string | undefined;
        const snapshot = await runInTab(tab, snapshotPage, {
            mode: (args.filter as 'interactive' | 'all' | undefined) ?? 'all',
            maxChars: (args.max_chars as number | undefined) ?? DEFAULT_MAX_CHARS,
            depth: (args.depth as number | undefined) ?? 15,
            ...rootRef ? { rootRef } : {},
        });
        if (snapshot.missingRef) throw new ToolError(`No element ${rootRef} on the page; call read_page without ref_id or find to get current refs.`);
        const { width, height, scrollY, pageHeight } = snapshot.viewport;
        return text([
            header(snapshot, tab.id),
            `Viewport ${width}x${height}, scrolled ${scrollY}/${Math.max(0, pageHeight - height)}px`,
            '',
            snapshot.text,
            snapshot.truncated ? `\n[Truncated: showing ${snapshot.text.length} of ${snapshot.totalChars} characters. Use filter "interactive", a smaller depth, ref_id for one section, or find.]` : '',
        ].join('\n').trimEnd());
    },
};

export const find: Tool = {
    name: 'find',
    description: 'Find visible controls by label, text, placeholder, aria-label, id or name. Returns refs to use with click and type. Use this when you know the label you want and do not need a full page outline; use get_page_text for article body text.',
    inputSchema: {
        type: 'object',
        properties: {
            tabId,
            query: { type: 'string', description: 'Text to look for, case-insensitive.' },
            limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum matches (default 20).' },
        },
        required: ['query'],
    },
    async run(args, context) {
        const tab = await workTab(args.tabId as number | undefined, context);
        const snapshot = await runInTab(tab, snapshotPage, {
            mode: 'interactive',
            maxChars: 20_000,
            query: args.query as string,
            limit: args.limit as number | undefined,
        });
        return text(`${header(snapshot, tab.id)}\n\n${snapshot.text}`);
    },
};

export const getPageText: Tool = {
    name: 'get_page_text',
    description: 'Get the plain text of the page, for reading articles, results and long content. It has no refs; use read_page or find to act on elements.',
    inputSchema: { type: 'object', properties: { tabId, max_chars: maxChars }, required: ['tabId'] },
    async run(args, context) {
        const tab = await workTab(args.tabId as number, context);
        const page = await runInTab(tab, pageText, (args.max_chars as number | undefined) ?? DEFAULT_MAX_CHARS);
        const cut = page.totalChars > page.text.length ? `\n\n[Truncated: showing ${page.text.length} of ${page.totalChars} characters.]` : '';
        return text(`${header(page, tab.id)}\n\n${page.text}${cut}`);
    },
};

export const PAGE_TOOLS = [readPage, find, getPageText];
