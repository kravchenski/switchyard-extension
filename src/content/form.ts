// Injected with chrome.scripting.executeScript, so it must be self-contained.

export interface FormResult {
    ok: boolean;
    error?: string;
    description?: string;
}

/** Sets a form control the way a person would leave it, so framework-managed state sees the change. */
export function setFormValue(ref: string, value: string | boolean | number): FormResult {
    const selector = `[data-sy-ref="${CSS.escape(ref)}"]`;
    const find = (root: Document | ShadowRoot): Element | null => {
        const direct = root.querySelector(selector);
        if (direct) return direct;
        for (const host of root.querySelectorAll('*')) {
            const inner = host.shadowRoot ? find(host.shadowRoot) : null;
            if (inner) return inner;
        }
        return null;
    };
    const element = find(document);
    if (!element) return { ok: false, error: `No element ${ref} on the page; call find or read_page for a current ref` };

    const text = String(value);
    const wantChecked = typeof value === 'boolean' ? value : !/^(false|0|off|no|unchecked)$/i.test(text.trim());
    const fire = (type: string) => element.dispatchEvent(new Event(type, { bubbles: true }));
    const setNative = (prototype: object, property: string, next: unknown) => {
        const setter = Object.getOwnPropertyDescriptor(prototype, property)?.set;
        if (setter) setter.call(element, next);
        else (element as unknown as Record<string, unknown>)[property] = next;
    };
    const blocked = (control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) =>
        control.disabled || ('readOnly' in control && control.readOnly);

    if (element instanceof HTMLSelectElement) {
        if (blocked(element)) return { ok: false, error: `${ref} is disabled` };
        const options = [...element.options];
        const wanted = text.trim().toLowerCase();
        const option = options.find(item => item.value === text)
            ?? options.find(item => item.text.trim().toLowerCase() === wanted)
            ?? options.find(item => item.text.trim().toLowerCase().includes(wanted));
        if (!option) return { ok: false, error: `No option "${text}" in ${ref}. Options: ${options.slice(0, 40).map(item => item.text.trim()).join(', ')}` };
        element.focus();
        setNative(HTMLSelectElement.prototype, 'value', option.value);
        option.selected = true;
        fire('input');
        fire('change');
        return { ok: true, description: `Selected "${option.text.trim()}"` };
    }

    if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')) {
        if (blocked(element)) return { ok: false, error: `${ref} is disabled` };
        if (element.checked !== wantChecked) {
            if (element.type === 'radio' && !wantChecked) {
                setNative(HTMLInputElement.prototype, 'checked', false);
                fire('input');
                fire('change');
            } else {
                element.click();
            }
        }
        return { ok: true, description: element.checked ? 'Checked' : 'Unchecked' };
    }

    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        if (element instanceof HTMLInputElement && element.type === 'file') return { ok: false, error: `${ref} is a file input; use upload_file` };
        if (blocked(element)) return { ok: false, error: `${ref} is disabled or read-only` };
        element.focus();
        setNative(element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value', text);
        element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
        fire('change');
        if (element.value !== text) return { ok: false, error: `${ref} did not accept "${text}" (it now holds "${element.value}")` };
        return { ok: true, description: element instanceof HTMLInputElement && element.type === 'password' ? 'Filled the password' : `Set to "${text.slice(0, 80)}"` };
    }

    const html = element as HTMLElement;
    if (html.isContentEditable) {
        html.focus();
        const range = document.createRange();
        range.selectNodeContents(html);
        const selection = getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        if (!document.execCommand('insertText', false, text) || html.innerText.trim() !== text.trim()) {
            html.textContent = text;
            html.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
        }
        return { ok: true, description: `Set to "${text.slice(0, 80)}"` };
    }

    const role = element.getAttribute('role');
    if (role === 'checkbox' || role === 'switch' || role === 'radio') {
        if ((element.getAttribute('aria-checked') === 'true') !== wantChecked) html.click();
        return { ok: true, description: element.getAttribute('aria-checked') === 'true' ? 'Checked' : 'Unchecked' };
    }

    return { ok: false, error: `${ref} is a ${element.tagName.toLowerCase()}${role ? ` with role ${role}` : ''}, not a form field; use computer to click or type into it` };
}
