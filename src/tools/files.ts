import { addCreatedFile, fileNames, findFile } from '../background/attachments.ts';
import { ensureSiteAllowed, webOrigin } from '../background/permissions.ts';
import { runInTab } from '../background/scripting.ts';
import { workTab } from '../background/session.ts';
import { uploadToRef } from '../content/upload.ts';
import { encodeText, formatSize, MAX_CREATED_BYTES, mimeTypeFor } from '../shared/attachments.ts';
import { json, ToolError, type Tool } from './registry.ts';

export const createFile: Tool = {
    name: 'create_file',
    description: 'Create a file the user can download from the chat and that upload_file can put into a page, e.g. a cover letter or a CSV. Text content by default; pass base64 for binary files. Creating a file with the name of one you made replaces it; a file the user attached or another agent made is never replaced.',
    inputSchema: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'File name with extension, e.g. cover-letter.md.' },
            content: { type: 'string', description: 'The file contents.' },
            encoding: { type: 'string', enum: ['text', 'base64'], description: 'How content is encoded (default text).' },
            mimeType: { type: 'string', description: 'Defaults to a type guessed from the extension.' },
        },
        required: ['name', 'content'],
    },
    async run(args, context) {
        const name = (args.name as string).trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
        if (!name) throw new ToolError('Give the file a name');
        let data: string;
        let size: number;
        if (args.encoding === 'base64') {
            data = (args.content as string).replace(/\s/g, '');
            try {
                size = atob(data).length;
            } catch {
                throw new ToolError('content is not valid base64');
            }
        } else {
            ({ data, size } = encodeText(args.content as string));
        }
        if (size > MAX_CREATED_BYTES) throw new ToolError(`The file is ${formatSize(size)}; the limit is ${formatSize(MAX_CREATED_BYTES)}`);
        const mimeType = (args.mimeType as string | undefined) || mimeTypeFor(name);
        addCreatedFile({ name, mimeType, size, data }, context.source);
        return json({ created: name, mimeType, size });
    },
};

export const uploadFile: Tool = {
    name: 'upload_file',
    description: 'Upload a file to a page without opening a system file dialog. Pass filePath for an existing absolute path on the computer running Chrome, or file for an attachment/create_file name. Pass a ref from any page outline or find for the file input or upload button; attached files also support drop zones. Use exactly one of file or filePath. A coding agent uploading a file it did not make itself always needs the user to approve it in the side panel.',
    inputSchema: {
        type: 'object',
        properties: {
            tabId: { type: 'integer', description: 'Tab id from tabs_context. Defaults to the current session tab.' },
            ref: { type: 'string', description: 'Ref of the file input, upload button or drop zone from read_page or find.' },
            file: { type: 'string', description: 'Name of an attached file or one made with create_file. Use this or filePath, not both.' },
            filePath: { type: 'string', description: 'Absolute path to an existing file on the computer running Chrome, e.g. /tmp/cv.pdf or C:\\Users\\me\\cv.pdf. Chrome reads it directly; no base64 or create_file call is needed. Use this or file, not both.' },
        },
        required: ['ref'],
    },
    async run(args, context) {
        if ((args.file !== undefined) === (args.filePath !== undefined)) throw new ToolError('Pass exactly one of file (attachment name) or filePath (absolute path on the computer running Chrome)');
        if (typeof args.filePath === 'string') {
            const filePath = args.filePath;
            if (!filePath || filePath.includes('\0') || !/^(\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(filePath)) throw new ToolError('filePath must be an absolute path on the computer running Chrome; relative paths and ~ are not supported');
            const tab = await workTab(args.tabId as number | undefined, context);
            const origin = webOrigin(tab.url);
            const ok = await context.confirm({ tool: 'upload_file', summary: `Upload the local file "${filePath}" to ${origin}?`, origin, sensitive: true });
            if (!ok) throw new ToolError(`The user did not allow uploading ${filePath}`);
            const { uploadLocalFile } = await import('../background/file-upload.ts');
            await uploadLocalFile({ tabId: tab.id, origin }, args.ref as string, filePath);
            return json({ uploaded: filePath.split(/[\\/]/).pop(), via: 'input' });
        }
        const stored = findFile(args.file as string);
        if (!stored) {
            const names = fileNames(context.source);
            throw new ToolError(names.length
                ? `No attached file "${args.file}". Attached: ${names.join(', ')}`
                : 'No files are attached. Use filePath for an existing file on the computer running Chrome, create_file to make one, or ask the user to attach it with + in the side panel.');
        }
        const { file } = stored;
        const tab = await workTab(args.tabId as number | undefined, context);
        const grant = await ensureSiteAllowed(tab, 'upload_file', `Upload "${file.name}"`, context);
        if (context.source === 'bridge' && stored.owner !== 'bridge') {
            const ok = await context.confirm({ tool: 'upload_file', summary: `A coding agent wants to upload your file "${file.name}" to ${grant.origin}. Allow it?`, origin: grant.origin, sensitive: true });
            if (!ok) throw new ToolError(`The user did not allow uploading ${file.name}`);
        }
        const result = await runInTab(grant, uploadToRef, args.ref as string, { name: file.name, mimeType: file.mimeType || 'application/octet-stream', data: file.data });
        if (!result.ok) throw new ToolError(result.error!);
        return json({ uploaded: file.name, via: result.via });
    },
};
