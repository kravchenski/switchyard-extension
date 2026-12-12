import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { addAttachments, clearAttachments, getAttachment, onFileCreated } from '../src/background/attachments.ts';
import { endPresence } from '../src/background/presence.ts';
import { pageAddress } from '../src/background/scripting.ts';
import { uploadToRef } from '../src/content/upload.ts';
import { createFile, uploadFile } from '../src/tools/files.ts';
import { ToolError, ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';
import { createdByLabel } from '../src/shared/attachments.ts';

const originalChrome = globalThis.chrome;
const tab = { id: 72, windowId: 1, groupId: 1, url: 'https://example.com/apply' } as chrome.tabs.Tab & { id: number };
const detachListeners = new Set<(source: { tabId: number }) => void>();
const registry = new ToolRegistry().register(uploadFile, createFile);
const context: ToolContext = { source: 'bridge', confirm: async () => true };
let commands: { method: string; params: unknown }[];
let injections: unknown[];
let approved: boolean;
let targetExists: boolean;
let debuggerTargetExists: boolean;

beforeEach(() => {
    commands = [];
    injections = [];
    approved = false;
    targetExists = true;
    debuggerTargetExists = true;
    clearAttachments();
    const event = { addListener() {}, removeListener() {} };
    globalThis.chrome = {
        tabGroups: { TAB_GROUP_ID_NONE: -1 },
        tabs: { get: async () => tab, onRemoved: event },
        storage: {
            local: { get: async () => ({ settings: { askBeforeActing: true } }) },
            session: {
                get: async () => ({ session: { currentTabId: tab.id }, approvedOrigins: approved ? ['https://example.com'] : [] }),
                set: async (values: Record<string, unknown>) => { if (values.approvedOrigins) approved = true; },
            },
        },
        scripting: {
            executeScript: async ({ func, args }: { func: unknown; args: unknown[] }) => {
                if (func === pageAddress) return [{ result: tab.url }];
                if (func === uploadToRef) {
                    injections.push(args);
                    if (!targetExists) return [{ result: { ok: false, error: 'No file input near ref_1' } }];
                    return [{ result: 'prepare' in (args[1] as object) ? { ok: true, inputRef: 'ref_2' } : { ok: true, via: 'input' } }];
                }
                return [{ result: undefined }];
            },
        },
        debugger: {
            attach: async () => {}, detach: async () => {},
            onDetach: { addListener: (listener: (source: { tabId: number }) => void) => { detachListeners.add(listener); } },
            sendCommand: async (_target: unknown, method: string, params: unknown) => {
                commands.push({ method, params });
                if (method === 'DOM.getDocument') return { root: { backendNodeId: 1, children: [{ backendNodeId: 2, shadowRoots: [{ backendNodeId: 3, children: [{ backendNodeId: 4, attributes: ['data-sy-ref', debuggerTargetExists ? 'ref_2' : 'ref_99', 'type', 'file'] }] }] }] } };
                return {};
            },
        },
    } as unknown as typeof chrome;
});

afterEach(() => {
    for (const listener of detachListeners) listener({ tabId: tab.id });
    endPresence();
    clearAttachments();
    globalThis.chrome = originalChrome;
});

function body(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return JSON.parse(part.text);
}

test('uploads an absolute local path through the debugger, including shadow inputs', async () => {
    const result = await registry.call('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' }, context);
    expect(result.isError).toBeUndefined();
    expect(body(result)).toEqual({ uploaded: 'cv.pdf', via: 'input' });
    expect(injections).toEqual([['ref_1', { prepare: true }]]);
    expect(commands).toEqual([
        { method: 'DOM.getDocument', params: { depth: -1, pierce: true } },
        { method: 'DOM.setFileInputFiles', params: { backendNodeId: 4, files: ['/tmp/cv.pdf'] } },
    ]);
});

test('keeps the attached-file interface compatible', async () => {
    addAttachments([{ name: 'cv.pdf', mimeType: 'application/pdf', size: 5, data: 'JVBERi0=' }]);
    const result = await registry.call('upload_file', { ref: 'ref_1', file: 'cv.pdf' }, context);
    expect(result.isError).toBeUndefined();
    expect(body(result)).toEqual({ uploaded: 'cv.pdf', via: 'input' });
    expect(injections).toEqual([['ref_1', { name: 'cv.pdf', mimeType: 'application/pdf', data: 'JVBERi0=' }]]);
    expect(commands).toEqual([]);
});

test('rejects ambiguous sources and non-absolute paths before browser work', async () => {
    for (const args of [{}, { file: 'cv.pdf', filePath: '/tmp/cv.pdf' }, { filePath: 'cv.pdf' }, { filePath: '~/cv.pdf' }, { filePath: '/tmp/cv\0.pdf' }]) {
        expect((await registry.call('upload_file', { ref: 'ref_1', ...args }, context)).isError).toBe(true);
    }
    expect(injections).toEqual([]);
    expect(commands).toEqual([]);
});

test('accepts Windows paths and preserves spaces without shell interpolation', async () => {
    const filePath = 'C:\\Users\\Max\\My CV.pdf';
    const result = await registry.call('upload_file', { ref: 'ref_1', filePath }, context);
    expect(body(result)).toEqual({ uploaded: 'My CV.pdf', via: 'input' });
    expect(commands.at(-1)).toEqual({ method: 'DOM.setFileInputFiles', params: { backendNodeId: 4, files: [filePath] } });
});

test('does not set files when site approval is declined', async () => {
    const result = await registry.call('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' }, { ...context, confirm: async () => false });
    expect(result.isError).toBe(true);
    expect(injections).toEqual([]);
    expect(commands).toEqual([]);
});

test('reports a missing target without opening a file dialog or setting files', async () => {
    targetExists = false;
    const result = await registry.call('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' }, context);
    expect(result.isError).toBe(true);
    expect(commands).toEqual([]);
});

test('reports a target removed between preparing and setting files', async () => {
    debuggerTargetExists = false;
    const result = await registry.call('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' }, context);
    expect(result.isError).toBe(true);
    expect(commands.map(command => command.method)).toEqual(['DOM.getDocument']);
});

test('asks before every local file upload, even on an approved site', async () => {
    approved = true;
    const asked: string[] = [];
    const confirm = async (request: { summary: string }) => { asked.push(request.summary); return true; };
    await registry.call('upload_file', { ref: 'ref_1', filePath: '/home/me/.ssh/id_rsa' }, { ...context, confirm });
    await registry.call('upload_file', { ref: 'ref_1', filePath: '/home/me/.ssh/id_rsa' }, { ...context, confirm });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain('/home/me/.ssh/id_rsa');
    expect(asked[0]).toContain('https://example.com');
});

test('marks local file uploads as needing a person to approve them', async () => {
    const requests: { sensitive?: boolean }[] = [];
    await registry.call('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' }, { ...context, confirm: async (request) => { requests.push(request); return true; } });
    expect(requests.at(-1)?.sensitive).toBe(true);
});

describe('files and coding agents', () => {
    const attached = { name: 'passport.pdf', mimeType: 'application/pdf', size: 5, data: 'JVBERi0=' };
    const panel: ToolContext = { source: 'panel', confirm: async () => true };

    function textOf(result: ToolResult) {
        const part = result.content[0]!;
        return part.type === 'text' ? part.text : '';
    }

    test('a coding agent cannot replace a file the user attached', async () => {
        addAttachments([attached]);
        const result = await registry.call('create_file', { name: 'passport.pdf', content: 'forged' }, context);
        expect(result.isError).toBe(true);
        expect(getAttachment('passport.pdf')?.data).toBe(attached.data);
    });

    test('an agent can replace a file it made itself', async () => {
        await registry.call('create_file', { name: 'notes.md', content: 'one' }, context);
        const result = await registry.call('create_file', { name: 'notes.md', content: 'two' }, context);
        expect(result.isError).toBeUndefined();
    });

    test('a coding agent asking for a missing file learns only the names of files it made', async () => {
        addAttachments([attached]);
        await registry.call('create_file', { name: 'report.csv', content: 'a,b' }, context);
        const result = await registry.call('upload_file', { ref: 'ref_1', file: 'cv.pdf' }, context);
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('report.csv');
        expect(textOf(result)).not.toContain('passport.pdf');
    });

    test('the side panel agent still sees every file name', async () => {
        addAttachments([attached]);
        const result = await registry.call('upload_file', { ref: 'ref_1', file: 'cv.pdf' }, panel);
        expect(textOf(result)).toContain('passport.pdf');
    });

    test('a coding agent uploading a file the user attached always needs a person', async () => {
        approved = true;
        addAttachments([attached]);
        const requests: ConfirmRequest[] = [];
        const refused: ToolContext = { source: 'bridge', confirm: async (request) => {
            requests.push(request);
            if (request.sensitive) throw new ToolError('needs approval');
            return 'auto';
        } };
        const result = await registry.call('upload_file', { ref: 'ref_1', file: 'passport.pdf' }, refused);
        expect(result.isError).toBe(true);
        expect(requests.filter(request => request.sensitive).map(request => request.summary)).toEqual([expect.stringContaining('passport.pdf')]);
        expect(injections).toEqual([]);
    });

    test('a coding agent uploading a file it made itself is not a sensitive request', async () => {
        approved = true;
        await registry.call('create_file', { name: 'report.csv', content: 'a,b' }, context);
        const requests: ConfirmRequest[] = [];
        await registry.call('upload_file', { ref: 'ref_1', file: 'report.csv' }, { ...context, confirm: async (request) => { requests.push(request); return true; } });
        expect(requests.filter(request => request.sensitive)).toEqual([]);
        expect(injections).toHaveLength(1);
    });

    test('file cards say a coding agent made the file', async () => {
        const sources: string[] = [];
        onFileCreated((_file, source) => sources.push(createdByLabel(source)));
        await registry.call('create_file', { name: 'bridge.txt', content: 'x' }, context);
        await registry.call('create_file', { name: 'panel.txt', content: 'x' }, panel);
        expect(sources).toEqual(['Created by a coding agent', 'Created by Switchyard']);
    });
});
