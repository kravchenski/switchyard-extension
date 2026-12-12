import { ToolError, type ConfirmRequest, type ToolContext } from '../tools/registry.ts';
import { loadSettings } from '../shared/settings.ts';
import { originOf } from './session.ts';

const STORAGE_KEY = 'approvedOrigins';

async function approvedOrigins() {
    const stored = await chrome.storage.session.get(STORAGE_KEY);
    return (stored[STORAGE_KEY] as string[] | undefined) ?? [];
}

export function webOrigin(url: string | undefined) {
    if (!url || !/^https?:\/\//i.test(url)) throw new ToolError('Switchyard acts only on http and https pages');
    const origin = originOf(url);
    if (!origin) throw new ToolError('This tab has no url to act on');
    return origin;
}

export function bridgeDecision(request: Pick<ConfirmRequest, 'sensitive'>, state: { panelOpen: boolean; autoApprove: boolean }) {
    if (state.panelOpen) return 'ask';
    if (state.autoApprove && !request.sensitive) return 'allow';
    return 'refuse';
}

export function ensureSiteAllowed(tab: chrome.tabs.Tab, tool: string, summary: string, context: ToolContext) {
    return ensureUrlAllowed(tab.url, tool, summary, context);
}

export function ensureReadAllowed(tab: chrome.tabs.Tab, tool: string, context: ToolContext) {
    return ensureSiteAllowed(tab, tool, 'Read the page', context);
}

/** Asks once per browser session before the agent reads, acts on or opens a site. */
export async function ensureUrlAllowed(url: string | undefined, tool: string, summary: string, context: ToolContext) {
    const origin = webOrigin(url);
    await ensureOriginAllowed(origin, tool, `${summary} on ${origin}. Allow Switchyard to read and act on this site?`, context);
}

export async function ensureOriginAllowed(origin: string, tool: string, question: string, context: ToolContext) {
    if (!(await loadSettings()).askBeforeActing) return;
    const approved = await approvedOrigins();
    if (approved.includes(origin)) return;
    const ok = await context.confirm({ tool, summary: question, origin });
    if (!ok) throw new ToolError(`The user did not allow acting on ${origin}`);
    await chrome.storage.session.set({ [STORAGE_KEY]: [...approved, origin] });
}
