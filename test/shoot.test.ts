import { afterEach, expect, test } from 'bun:test';
import { chromeStub } from '../scripts/shoot.ts';

afterEach(() => {
    delete (globalThis as any).chrome;
});

async function panelMessages(scene: Parameters<typeof chromeStub>[0]) {
    new Function(chromeStub(scene))();
    const received: any[] = [];
    (globalThis as any).chrome.runtime.connect({ name: 'panel' }).onMessage.addListener((message: any) => received.push(message));
    await Bun.sleep(5);
    return received.map(message => message.type);
}

test('feeds the side panel a chat with a permission prompt', async () => {
    expect(await panelMessages('confirm')).toEqual(['bridge', 'models', 'transcript', 'confirm']);
});

test('leaves the empty panel without a transcript or prompt', async () => {
    new Function(chromeStub('empty'))();
    const received: any[] = [];
    (globalThis as any).chrome.runtime.connect({ name: 'panel' }).onMessage.addListener((message: any) => received.push(message));
    await Bun.sleep(5);
    expect(received.find(message => message.type === 'transcript').events).toEqual([]);
    expect(received.some(message => message.type === 'confirm')).toBe(false);
});
