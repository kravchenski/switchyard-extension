import type { AgentEvent } from '../background/agent.ts';
import type { ConfirmRequest } from '../tools/registry.ts';
import type { Attachment } from './attachments.ts';
import type { PageDocument } from '../content/page-tree.ts';

export const PANEL_PORT = 'panel';

export type PanelToBackground =
    | { type: 'confirm-reply'; id: string; ok: boolean }
    | { type: 'chat'; text: string; attachments?: Attachment[] }
    | { type: 'answer'; id: string; text: string }
    | { type: 'stop' }
    | { type: 'reset' }
    | { type: 'list-models' };

export type BackgroundToPanel =
    | { type: 'confirm'; id: string; request: ConfirmRequest }
    | { type: 'transcript'; events: AgentEvent[]; running: boolean }
    | { type: 'agent'; event: AgentEvent }
    | { type: 'models'; models: string[]; error?: string }
    | { type: 'bridge'; status: BridgeStatus };

export interface BridgeStatus {
    enabled: boolean;
    connected: boolean;
    error?: string;
}

export interface ParseRequest {
    target: 'offscreen';
    type: 'parse';
    html: string;
    url: string;
}

export type ParseReply = { page: PageDocument } | { error: string };

export function isParseRequest(message: unknown): message is ParseRequest {
    if (typeof message !== 'object' || message === null) return false;
    const candidate = message as Partial<ParseRequest>;
    return candidate.target === 'offscreen' && candidate.type === 'parse' && typeof candidate.html === 'string' && typeof candidate.url === 'string';
}
