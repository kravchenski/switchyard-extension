import { ToolError, type ToolContext } from '../tools/registry.ts';
import { cdp } from './debugger.ts';
import { isScriptable, originOf, waitForLoad, type WorkTab } from './session.ts';
import { tabLabel } from './permissions.ts';

const START_TIMEOUT_MS = 2_000;

type Outcome = 'started' | 'dialog' | 'quiet';

async function confirmLeaving(tab: WorkTab, context: Pick<ToolContext, 'confirm'>) {
    return context.confirm({ tool: 'navigate', summary: `Leave ${await tabLabel(tab)} and discard its unsaved changes?`, origin: originOf(tab.url), sensitive: true });
}

export async function leaveAndLoad(tab: WorkTab, start: () => Promise<unknown>, force: boolean, context: Pick<ToolContext, 'confirm'>) {
    if (!isScriptable(tab.url)) {
        await start();
        await waitForLoad(tab.id);
        return;
    }
    await cdp(tab.id, 'Page.enable');
    let onDialog: () => void = () => {};
    const dialog = new Promise<Outcome>(resolve => { onDialog = () => resolve('dialog'); });
    const dialogListener = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
        if (source.tabId === tab.id && method === 'Page.javascriptDialogOpening' && (params as { type?: string } | undefined)?.type === 'beforeunload') onDialog();
    };
    let onStart: () => void = () => {};
    const started = new Promise<Outcome>(resolve => { onStart = () => resolve('started'); });
    const updateListener = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
        if (id === tab.id && (info.status === 'loading' || info.url)) onStart();
    };
    chrome.debugger.onEvent.addListener(dialogListener);
    chrome.tabs.onUpdated.addListener(updateListener);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await start();
        const quiet = new Promise<Outcome>(resolve => { timer = setTimeout(() => resolve('quiet'), START_TIMEOUT_MS); });
        const outcome = await Promise.race([dialog, started, quiet]);
        if (outcome === 'dialog') {
            const leave = force && await confirmLeaving(tab, context) !== false;
            await cdp(tab.id, 'Page.handleJavaScriptDialog', { accept: leave });
            if (force && !leave) throw new ToolError('The user did not allow leaving this page, which would discard its unsaved changes. The page was left as it is.');
            if (!force) throw new ToolError('The page asked to confirm leaving it, which would discard unsaved changes. Navigation was cancelled; call navigate again with force: true to leave anyway.');
        }
    } finally {
        clearTimeout(timer);
        chrome.debugger.onEvent.removeListener(dialogListener);
        chrome.tabs.onUpdated.removeListener(updateListener);
    }
    await waitForLoad(tab.id);
}
