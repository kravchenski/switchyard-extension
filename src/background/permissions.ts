import { ToolError, type Confirmation, type ConfirmRequest, type ToolContext } from '../tools/registry.ts';
import { loadSettings } from '../shared/settings.ts';
import { isScriptable, originOf } from './session.ts';

const STORAGE_KEY = 'approvedOrigins';
const NOT_APPROVED = 'not approved yet; reading it will ask';
const NOT_WEB = 'not an http or https page; Switchyard does not read it';

export type TabView = { title?: string; url?: string } | { origin?: string; note: string };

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

/** Coding agents get the panel's prompt when it is open; otherwise the bridge auto-approve setting decides. */
export async function confirmForBridge(request: ConfirmRequest, state: { panelOpen: boolean; autoApprove: boolean }, ask: (request: ConfirmRequest) => Promise<boolean>): Promise<Confirmation> {
    const decision = bridgeDecision(request, state);
    if (decision === 'ask') return ask(request);
    if (decision === 'allow') return 'auto';
    if (request.sensitive) throw new ToolError(`${request.summary}: needs approval. Ask the user to open the Switchyard side panel in Chrome.`);
    throw new ToolError(`${request.summary}: needs approval. Ask the user to open the Switchyard side panel in Chrome, or to allow agents to act without asking in the extension settings.`);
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
    if (ok === 'auto') return;
    await chrome.storage.session.set({ [STORAGE_KEY]: [...approved, origin] });
}

export async function isApproved(url: string | undefined) {
    if (!(await loadSettings()).askBeforeActing) return true;
    const origin = isScriptable(url) ? originOf(url) : undefined;
    return !!origin && (await approvedOrigins()).includes(origin);
}

function siteOf(url: string | undefined) {
    try {
        const parsed = new URL(url ?? '');
        return parsed.host ? `${parsed.protocol}//${parsed.host}` : parsed.protocol;
    } catch {
        return undefined;
    }
}

export async function tabView(tab: chrome.tabs.Tab): Promise<TabView> {
    if (await isApproved(tab.url)) return { title: tab.title, url: tab.url };
    return { origin: siteOf(tab.url), note: isScriptable(tab.url) ? NOT_APPROVED : NOT_WEB };
}

export async function tabLabel(tab: chrome.tabs.Tab) {
    const view = await tabView(tab);
    return 'note' in view ? view.origin ?? 'a tab without an address' : `"${view.title ?? view.url}"`;
}
