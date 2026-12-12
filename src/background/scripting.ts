import { ToolError } from '../tools/registry.ts';
import { ensureOnSite, type SiteGrant } from './permissions.ts';

/** Reports the address of the document it runs in, so a later injection can be bound to that document. */
export function pageAddress() {
    return location.href;
}

async function boundTarget(grant: SiteGrant): Promise<chrome.scripting.InjectionTarget> {
    const [probe] = await chrome.scripting.executeScript({ target: { tabId: grant.tabId }, func: pageAddress });
    ensureOnSite(grant, probe?.result);
    return probe?.documentId ? { tabId: grant.tabId, documentIds: [probe.documentId] } : { tabId: grant.tabId };
}

/** Runs a self-contained function in the top frame of the document that is on the granted site and returns its result. */
export async function runInTab<Args extends unknown[], Result>(
    grant: SiteGrant,
    func: (...args: Args) => Result,
    ...args: Args
): Promise<Awaited<Result>> {
    const target = await boundTarget(grant);
    const [injection] = await chrome.scripting.executeScript({ target, func, args }).catch((error: unknown) => {
        if (!target.documentIds) throw error;
        throw new ToolError(`The page in tab ${grant.tabId} changed before Switchyard could read or act on it; nothing was done. Try again.`);
    });
    if (!injection) throw new ToolError('The page did not return a result');
    return injection.result as Awaited<Result>;
}
