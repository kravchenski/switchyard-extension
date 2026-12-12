import type { Attachment } from '../shared/attachments.ts';
import { ToolError, type ToolSource } from '../tools/registry.ts';

type FileOwner = 'user' | ToolSource;

export interface StoredFile {
    file: Attachment;
    owner: FileOwner;
}

// Files attached or created in this conversation, by name, so upload_file can put them into pages.
// They live only in memory; nothing is written to disk unless the user downloads a file from the chat.
const files = new Map<string, StoredFile>();
const createdListeners = new Set<(file: Attachment, source: ToolSource) => void>();

export function addAttachments(attachments: Attachment[]) {
    for (const file of attachments) files.set(file.name, { file, owner: 'user' });
}

/** Stores a file an agent made and tells the chat so the user can see and download it; it never replaces a file someone else put there. */
export function addCreatedFile(file: Attachment, source: ToolSource) {
    const existing = files.get(file.name);
    if (existing && existing.owner !== source) {
        throw new ToolError(`There is already a file named "${file.name}" that ${existing.owner === 'user' ? 'the user attached' : 'another agent made'}; give the new file another name`);
    }
    files.set(file.name, { file, owner: source });
    for (const listener of createdListeners) listener(file, source);
}

export function onFileCreated(listener: (file: Attachment, source: ToolSource) => void) {
    createdListeners.add(listener);
}

export function findFile(name: string) {
    return files.get(name);
}

export function getAttachment(name: string) {
    return files.get(name)?.file;
}

/** The file names an agent may be told about: a coding agent learns only the files it made. */
export function fileNames(viewer: ToolSource) {
    return [...files.entries()].filter(([, stored]) => viewer === 'panel' || stored.owner === viewer).map(([name]) => name);
}

export function clearAttachments() {
    files.clear();
}
