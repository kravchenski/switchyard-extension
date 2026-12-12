import { addTab, fake, pageNavigates, resetChrome } from './fake-chrome.ts';
import { beforeEach, expect, test } from 'bun:test';
import { endPresence } from '../src/background/presence.ts';
import { setFormValue } from '../src/content/form.ts';
import { formInput } from '../src/tools/form.ts';
import { ToolRegistry, type ConfirmRequest, type ToolContext, type ToolResult } from '../src/tools/registry.ts';

const registry = new ToolRegistry().register(formInput);
let asked: ConfirmRequest[];
let approve: boolean;
let tab: ReturnType<typeof addTab>;
let pageAnswer: { ok: boolean; error?: string; description?: string };
const context: ToolContext = { source: 'panel', confirm: async (request) => { asked.push(request); return approve; } };

beforeEach(() => {
    resetChrome();
    endPresence();
    asked = [];
    approve = true;
    tab = addTab({ url: 'https://forms.example/apply' });
    pageAnswer = { ok: true, description: 'Selected "Portugal"' };
    fake.script = (func) => func === setFormValue ? pageAnswer : undefined;
});

function textOf(result: ToolResult) {
    const part = result.content[0]!;
    if (part.type !== 'text') throw new Error('Expected text');
    return part.text;
}

function formCalls() {
    return fake.injections.filter(injection => injection.func === setFormValue).map(injection => injection.args);
}

test('sets a value in the page and reports what changed', async () => {
    const result = await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Portugal' }, context);
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain('Selected "Portugal"');
    expect(formCalls()).toEqual([['ref_3', 'Portugal']]);
});

test('passes booleans and numbers through unchanged', async () => {
    await registry.call('form_input', { tabId: tab.id, ref: 'ref_4', value: true }, context);
    await registry.call('form_input', { tabId: tab.id, ref: 'ref_5', value: 42 }, context);
    expect(formCalls()).toEqual([['ref_4', true], ['ref_5', 42]]);
});

test('rejects values that are not a string, boolean or number', async () => {
    for (const value of [{ a: 1 }, ['x'], null]) {
        expect((await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value }, context)).isError).toBe(true);
    }
    expect(formCalls()).toEqual([]);
});

test('reports a field the page cannot set as an error', async () => {
    pageAnswer = { ok: false, error: 'No option "Atlantis" in ref_3. Options: Portugal, Spain' };
    const result = await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Atlantis' }, context);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Options: Portugal, Spain');
});

test('asks before acting on a new site and changes nothing when declined', async () => {
    fake.local.settings = { askBeforeActing: true };
    approve = false;
    const result = await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Portugal' }, context);
    expect(result.isError).toBe(true);
    expect(asked[0]!.summary).toContain('https://forms.example');
    expect(formCalls()).toEqual([]);
});

test('refuses pages that are not http or https', async () => {
    tab.url = 'chrome-extension://abc/options.html';
    expect((await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'x' }, context)).isError).toBe(true);
    expect(formCalls()).toEqual([]);
});

test('needs tabId, ref and value', async () => {
    for (const args of [{ ref: 'ref_3', value: 'x' }, { tabId: tab.id, value: 'x' }, { tabId: tab.id, ref: 'ref_3' }]) {
        expect((await registry.call('form_input', args, context)).isError).toBe(true);
    }
});

test('a site allowed automatically for a coding agent is not saved as approved by the user', async () => {
    fake.local.settings = { askBeforeActing: true };
    const automatic: ToolContext = { source: 'bridge', confirm: async () => 'auto' };
    expect((await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Portugal' }, automatic)).isError).toBeUndefined();
    expect(fake.session.approvedOrigins ?? []).toEqual([]);
    await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Spain' }, context);
    expect(asked.map(request => request.origin)).toEqual(['https://forms.example']);
});

test('changes nothing when the page moves to another site while the user approves', async () => {
    fake.local.settings = { askBeforeActing: true };
    const moving: ToolContext = { source: 'panel', confirm: async () => { pageNavigates(tab.id, 'https://mail.example/inbox'); return true; } };
    const result = await registry.call('form_input', { tabId: tab.id, ref: 'ref_3', value: 'Portugal' }, moving);
    expect(result.isError).toBe(true);
    expect(formCalls()).toEqual([]);
});
