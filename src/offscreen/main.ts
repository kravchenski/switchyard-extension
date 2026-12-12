import { pageDocument } from '../content/page-tree.ts';
import { answerParse } from './answer.ts';

function baseHref(parsed: Document, url: string) {
    const declared = parsed.querySelector('base[href]')?.getAttribute('href');
    if (!declared) return url;
    try {
        return new URL(declared, url).href;
    } catch {
        return url;
    }
}

function parsePage(html: string, url: string) {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const base = parsed.createElement('base');
    base.href = baseHref(parsed, url);
    parsed.head.prepend(base);
    return pageDocument(undefined, parsed, url);
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => answerParse(message, sendResponse, parsePage));
