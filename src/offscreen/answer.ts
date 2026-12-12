import type { PageDocument } from '../content/page-tree.ts';
import { isParseRequest, type ParseReply } from '../shared/messages.ts';

export function answerParse(message: unknown, reply: (answer: ParseReply) => void, parse: (html: string, url: string) => PageDocument) {
    if (!isParseRequest(message)) return false;
    try {
        reply({ page: parse(message.html, message.url) });
    } catch (error) {
        reply({ error: error instanceof Error ? error.message : String(error) });
    }
    return false;
}
