import type { PageDocument } from '../content/page-tree.ts';
import type { ParseReply, ParseRequest } from '../shared/messages.ts';
import { ToolError } from '../tools/registry.ts';

const DOCUMENT_PATH = 'offscreen.html';
let creating: Promise<void> | undefined;

async function hasDocument() {
    const contexts = await chrome.runtime.getContexts({
        contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
        documentUrls: [chrome.runtime.getURL(DOCUMENT_PATH)],
    });
    return contexts.length > 0;
}

async function ensureDocument() {
    if (await hasDocument()) return;
    creating ??= chrome.offscreen.createDocument({
        url: DOCUMENT_PATH,
        reasons: [chrome.offscreen.Reason.DOM_PARSER],
        justification: 'Read the HTML of web pages fetched by web_search and web_fetch without opening tabs',
    }).finally(() => {
        creating = undefined;
    });
    await creating;
}

export async function parseInOffscreen(html: string, url: string): Promise<PageDocument> {
    await ensureDocument();
    const request: ParseRequest = { target: 'offscreen', type: 'parse', html, url };
    const reply = await chrome.runtime.sendMessage<ParseRequest, ParseReply | undefined>(request);
    if (!reply) throw new ToolError('The page could not be read');
    if ('error' in reply) throw new ToolError(reply.error);
    return reply.page;
}
