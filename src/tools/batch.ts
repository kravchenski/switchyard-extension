import { errorResult, ToolError, type Args, type Tool, type ToolContent, type ToolContext, type ToolResult } from './registry.ts';

interface Runner {
    call(name: string, args: unknown, context: ToolContext): Promise<ToolResult>;
}

interface BatchAction {
    tool: string;
    args?: Args;
}

const NOT_BATCHABLE = new Set(['browser_batch', 'ask_user']);
const PAGE_TOOLS = new Set(['navigate', 'computer', 'read_page', 'find', 'form_input', 'get_page_text', 'upload_file']);

function label(index: number, action: BatchAction) {
    const detail = typeof action.args?.action === 'string' ? ` ${action.args.action}` : '';
    return `${index + 1}. ${action.tool}${detail}`;
}

function refusal(action: BatchAction) {
    if (NOT_BATCHABLE.has(action.tool)) return `${action.tool} cannot run inside browser_batch`;
    if (PAGE_TOOLS.has(action.tool) && typeof action.args?.tabId !== 'number') return `${action.tool} inside browser_batch needs an explicit tabId`;
    return undefined;
}

export function browserBatch(runner: Runner): Tool {
    return {
        name: 'browser_batch',
        description: 'Run several browser tool calls in order as one step, e.g. click a field, type, press Enter and take a screenshot. Each action is {tool, args} with the same arguments that tool takes; every page action needs an explicit tabId. Stops at the first error and returns each result.',
        inputSchema: {
            type: 'object',
            properties: {
                actions: {
                    type: 'array',
                    description: 'Tool calls to run in order.',
                    items: {
                        type: 'object',
                        properties: {
                            tool: { type: 'string', description: 'Tool name, e.g. computer or navigate.' },
                            args: { type: 'object', description: 'Arguments for that tool.' },
                        },
                        required: ['tool'],
                    },
                },
            },
            required: ['actions'],
        },
        async run(args, context) {
            const actions = args.actions as BatchAction[];
            if (!actions.length) throw new ToolError('Pass at least one action');
            const content: ToolContent[] = [];
            for (const [index, action] of actions.entries()) {
                if (context.signal?.aborted) break;
                const reason = refusal(action);
                const result = reason ? errorResult(reason) : await runner.call(action.tool, action.args ?? {}, context);
                content.push({ type: 'text', text: `[${label(index, action)}${result.isError ? ' failed' : ''}]` }, ...result.content);
                if (result.isError) {
                    const skipped = actions.length - index - 1;
                    if (skipped) content.push({ type: 'text', text: `Stopped at the first error; ${skipped} later action${skipped === 1 ? '' : 's'} did not run.` });
                    return { content, isError: true };
                }
            }
            return { content };
        },
    };
}
