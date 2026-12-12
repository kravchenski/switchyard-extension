import { describe, expect, test } from 'bun:test';
import { answerParse } from '../src/offscreen/answer.ts';
import type { ParseReply } from '../src/shared/messages.ts';
import { parseHtml } from './html.ts';

function ask(message: unknown, parse = parseHtml) {
    const replies: ParseReply[] = [];
    const handled = answerParse(message, reply => replies.push(reply), parse);
    return { handled, replies };
}

describe('offscreen parser', () => {
    test('answers a parse request addressed to it with the page document', () => {
        const { handled, replies } = ask({ target: 'offscreen', type: 'parse', html: '<title>T</title><p><a href="/x">Link</a></p>', url: 'https://site.example/dir/page' });

        expect(handled).toBe(false);
        expect(replies).toHaveLength(1);
        const reply = replies[0]!;
        if (!('page' in reply)) throw new Error('expected a page');
        expect(reply.page.title).toBe('T');
        expect(reply.page.url).toBe('https://site.example/dir/page');
    });

    test('ignores messages meant for the background', () => {
        for (const message of [{ type: 'stop-agent' }, { type: 'list-models' }, { target: 'offscreen', type: 'other' }, null, 'parse', { target: 'offscreen', type: 'parse', html: 1, url: 'x' }]) {
            const { handled, replies } = ask(message);
            expect(handled).toBe(false);
            expect(replies).toEqual([]);
        }
    });

    test('replies with an error instead of throwing when parsing fails', () => {
        const { replies } = ask({ target: 'offscreen', type: 'parse', html: '', url: 'https://a.example/' }, () => { throw new Error('broken'); });

        expect(replies).toEqual([{ error: 'broken' }]);
    });
});
