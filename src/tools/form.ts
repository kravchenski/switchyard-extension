import { ensureSiteAllowed } from '../background/permissions.ts';
import { runInTab } from '../background/scripting.ts';
import { workTab } from '../background/session.ts';
import { setFormValue } from '../content/form.ts';
import { text, ToolError, type Tool } from './registry.ts';

export const formInput: Tool = {
    name: 'form_input',
    description: 'Set a form field by ref: text inputs and textareas take text, selects take an option value or its visible text, checkboxes and radios take true or false, contenteditable areas take text. Fires the input and change events pages listen for. For fields that react to each keystroke, such as autocomplete, click and use computer type instead.',
    inputSchema: {
        type: 'object',
        properties: {
            tabId: { type: 'integer', description: 'Tab id from tabs_context.' },
            ref: { type: 'string', description: 'Ref of the field from read_page or find.' },
            value: { type: ['string', 'boolean', 'number'], description: 'The new value.' },
            action_summary: { type: 'string', description: 'A few words on what this step does, shown to the user.' },
        },
        required: ['tabId', 'ref', 'value'],
    },
    async run(args, context) {
        const ref = args.ref as string;
        const value = args.value as string | boolean | number;
        const tab = await workTab(args.tabId as number, context);
        const grant = await ensureSiteAllowed(tab, 'form_input', `Set ${ref} to "${String(value).slice(0, 40)}"`, context);
        const result = await runInTab(grant, setFormValue, ref, value);
        if (!result.ok) throw new ToolError(result.error ?? `Could not set ${ref}`);
        return text(`${result.description} in ${ref}`);
    },
};
