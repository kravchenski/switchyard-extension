// Functions in this file are injected with chrome.scripting.executeScript({ func }).
// Chrome serializes each one on its own, so every helper must live inside the function body.

export interface SnapshotOptions {
    mode: 'interactive' | 'all';
    maxChars: number;
    depth?: number;
    rootRef?: string;
    candidates?: boolean;
    /** Briefly let action-triggered rendering and lazy loading finish before reading. */
    settle?: boolean;
}

export interface Snapshot {
    url: string;
    title: string;
    viewport: { width: number; height: number; scrollX: number; scrollY: number; pageHeight: number };
    text: string;
    truncated: boolean;
    totalChars: number;
    missingRef?: boolean;
    candidates?: FindCandidate[];
}

export interface FindCandidate {
    ref: string;
    role: string;
    name: string;
    line: string;
    interactive: boolean;
    inViewport: boolean;
    placeholder?: string;
    label?: string;
    title?: string;
    aria?: string;
    text?: string;
    nearby?: string;
    type?: string;
    attributes?: string;
    value?: string;
    href?: string;
}

export async function snapshotPage(options: SnapshotOptions): Promise<Snapshot> {
    if (options.settle && document.body) {
        await new Promise<void>(resolve => {
            let quietTimer: ReturnType<typeof setTimeout>;
            const done = () => {
                clearTimeout(quietTimer);
                clearTimeout(deadline);
                observer.disconnect();
                resolve();
            };
            const quiet = () => { clearTimeout(quietTimer); quietTimer = setTimeout(done, 150); };
            const observer = new MutationObserver(quiet);
            const deadline = setTimeout(done, 1200);
            observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });
            quiet();
        });
    }
    const REF_ATTRIBUTE = 'data-sy-ref';
    const INTERACTIVE_ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'switch', 'textbox', 'combobox', 'searchbox', 'slider', 'spinbutton', 'treeitem']);
    const LANDMARKS = new Set(['main', 'navigation', 'banner', 'contentinfo', 'complementary', 'form', 'search', 'dialog', 'region', 'heading', 'list', 'table', 'row', 'img']);
    const TAG_ROLES: Record<string, string> = {
        a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', summary: 'button',
        h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
        nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo', aside: 'complementary',
        form: 'form', dialog: 'dialog', ul: 'list', ol: 'list', table: 'table', tr: 'row', img: 'img', option: 'option',
    };
    const INPUT_ROLES: Record<string, string> = {
        checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'searchbox',
        button: 'button', submit: 'button', reset: 'button', image: 'button',
    };
    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD', 'META', 'LINK']);

    const state = window as unknown as { __syRefCounter?: number };
    state.__syRefCounter ??= 0;
    // A reloaded extension gets a new isolated world while old refs remain in the DOM.
    // Recover the counter and repair duplicates before assigning any new refs.
    const existingRefs: Element[] = [];
    const collectRefs = (root: Document | ShadowRoot) => {
        for (const element of root.querySelectorAll(`[${REF_ATTRIBUTE}]`)) {
            existingRefs.push(element);
            const match = /^ref_(\d+)$/.exec(element.getAttribute(REF_ATTRIBUTE)!);
            if (match) state.__syRefCounter = Math.max(state.__syRefCounter!, Number(match[1]));
        }
        for (const element of root.querySelectorAll('*')) {
            if (element.shadowRoot) collectRefs(element.shadowRoot);
        }
    };
    collectRefs(document);
    const occupiedRefs = new Set<string>();
    for (const element of existingRefs) {
        let ref = element.getAttribute(REF_ATTRIBUTE)!;
        if (occupiedRefs.has(ref)) {
            ref = `ref_${++state.__syRefCounter!}`;
            element.setAttribute(REF_ATTRIBUTE, ref);
        }
        occupiedRefs.add(ref);
    }

    const clean = (value: string | null | undefined, max = 100) => {
        const text = (value ?? '').replace(/\s+/g, ' ').trim();
        return text.length > max ? `${text.slice(0, max - 1)}…` : text;
    };

    const roleOf = (element: Element) => {
        const explicit = element.getAttribute('role');
        if (explicit) return explicit.split(' ')[0]!;
        const tag = element.tagName.toLowerCase();
        if (tag === 'input') {
            const type = (element as HTMLInputElement).type;
            return type === 'hidden' ? '' : INPUT_ROLES[type] ?? 'textbox';
        }
        if (tag === 'a' && !element.hasAttribute('href')) return '';
        if ((element as HTMLElement).isContentEditable && element.getAttribute('contenteditable') !== null) return 'textbox';
        return TAG_ROLES[tag] ?? '';
    };

    const isInteractive = (element: Element, role: string) => {
        if (INTERACTIVE_ROLES.has(role)) return true;
        if (element.hasAttribute('onclick')) return true;
        const tabIndex = element.getAttribute('tabindex');
        return tabIndex !== null && Number(tabIndex) >= 0;
    };

    // A container without a box can still have visible children (display:contents,
    // zero-size SPA wrappers). Test the element before describing it, not before walking it.
    const isVisible = (element: Element) => {
        if (element.getAttribute('aria-hidden') === 'true') return false;
        const el = element as HTMLElement & { checkVisibility?: (options?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }) => boolean };
        if (typeof el.checkVisibility === 'function') {
            return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
        }
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    const isHiddenSubtree = (element: Element) => {
        if (element.getAttribute('aria-hidden') === 'true') return true;
        const style = getComputedStyle(element);
        return style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden';
    };

    /** Own text of the element: direct text nodes plus leaf descendants (skips nested controls). */
    const ownText = (element: Element, max = 300) => {
        let text = '';
        const visit = (node: Node) => {
            if (text.length >= max) return;
            if (node.nodeType === Node.TEXT_NODE) {
                text += node.textContent ?? '';
                return;
            }
            if (!(node instanceof Element)) return;
            const tag = node.tagName.toUpperCase();
            if (SKIP_TAGS.has(tag) || isInteractive(node, roleOf(node))) return;
            for (const child of node.childNodes) visit(child);
        };
        for (const child of element.childNodes) visit(child);
        return clean(text, max);
    };

    const nameOf = (element: Element, role: string) => {
        const label = element.getAttribute('aria-label');
        if (label) return clean(label);
        const labelledBy = element.getAttribute('aria-labelledby');
        if (labelledBy) {
            const text = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
            if (text.trim()) return clean(text);
        }
        if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
            const labels = element.labels ? [...element.labels].map(item => item.textContent).join(' ') : '';
            if (labels.trim()) return clean(labels);
            if ('placeholder' in element && element.placeholder) return clean(element.placeholder);
        }
        const alt = element.getAttribute('alt') ?? element.getAttribute('title');
        if (alt) return clean(alt);
        // Containers would otherwise be named after all the text inside them.
        const namedByRole = !role || (LANDMARKS.has(role) && role !== 'heading' && role !== 'img');
        if (namedByRole) {
            // A roleless clickable div (tabindex, onclick) still needs a name for find and for the model.
            const clickable = isInteractive(element, role) || element.hasAttribute('onclick');
            if (!clickable) return '';
            return ownText(element) || clean(element.textContent);
        }
        const text = clean((element as HTMLElement).innerText ?? element.textContent);
        if (text) return text;
        const labelled = element.querySelector('img[alt], [aria-label], [title]');
        return clean(labelled?.getAttribute('alt') || labelled?.getAttribute('aria-label') || labelled?.getAttribute('title'));
    };

    const refOf = (element: Element) => {
        let ref = element.getAttribute(REF_ATTRIBUTE);
        if (!ref) {
            ref = `ref_${++state.__syRefCounter!}`;
            element.setAttribute(REF_ATTRIBUTE, ref);
        }
        return ref;
    };

    const describe = (element: Element, role: string) => {
        const parts = [`[${refOf(element)}]`, role || element.tagName.toLowerCase()];
        const name = nameOf(element, role);
        if (name) parts.push(JSON.stringify(name));
        if (role === 'heading') parts.push(`level=${element.tagName.slice(1)}`);
        if (element instanceof HTMLAnchorElement && element.href) parts.push(`href=${clean(element.href, 120)}`);
        if (element instanceof HTMLInputElement) {
            if (element.type === 'checkbox' || element.type === 'radio') parts.push(element.checked ? 'checked' : 'unchecked');
            else if (element.type !== 'password' && element.value) parts.push(`value=${JSON.stringify(clean(element.value, 60))}`);
            if (!['text', 'checkbox', 'radio', 'submit', 'button'].includes(element.type)) parts.push(`type=${element.type}`);
        }
        if (element instanceof HTMLTextAreaElement && element.value) parts.push(`value=${JSON.stringify(clean(element.value, 60))}`);
        if (element instanceof HTMLSelectElement) parts.push(`value=${JSON.stringify(clean(element.selectedOptions[0]?.textContent, 60))}`);
        if ((element as HTMLButtonElement).disabled) parts.push('disabled');
        const expanded = element.getAttribute('aria-expanded');
        if (expanded) parts.push(`expanded=${expanded}`);
        return parts.join(' ');
    };

    /** Walks light and shadow trees; Chrome's querySelectorAll does not enter open shadow roots. */
    const eachElement = (visit: (element: Element) => void) => {
        const walkRoot = (root: Document | ShadowRoot) => {
            for (const element of root.querySelectorAll('*')) {
                visit(element);
                if (element.shadowRoot) walkRoot(element.shadowRoot);
            }
        };
        walkRoot(document);
    };

    const lines: string[] = [];
    let total = 0;
    let truncated = false;
    const push = (line: string) => {
        total += line.length + 1;
        if (truncated || total > options.maxChars) {
            truncated = true;
            return;
        }
        lines.push(line);
    };
    const findRef = (root: Document | ShadowRoot, ref: string): Element | null => {
        const direct = root.querySelector(`[${REF_ATTRIBUTE}="${CSS.escape(ref)}"]`);
        if (direct) return direct;
        for (const host of root.querySelectorAll('*')) {
            const inner = host.shadowRoot ? findRef(host.shadowRoot, ref) : null;
            if (inner) return inner;
        }
        return null;
    };
    const viewport = {
        width: innerWidth,
        height: innerHeight,
        scrollX: Math.round(scrollX),
        scrollY: Math.round(scrollY),
        pageHeight: document.documentElement.scrollHeight,
    };
    const maxDepth = options.depth ?? Number.POSITIVE_INFINITY;

    if (options.candidates) {
        const MAX_CANDIDATES = 3000;
        const CONTAINERS = 'li, article, section, fieldset, form, tr, [role="listitem"], [role="row"], [role="group"], [role="dialog"], [role="article"]';
        const attribute = (element: Element, name: string) => element.getAttribute(name) || undefined;
        const joined = (...parts: (string | null | undefined)[]) => clean(parts.filter(Boolean).join(' '), 160) || undefined;
        const labelText = (element: Element) => {
            const labels = (element as HTMLInputElement).labels;
            if (labels?.length) return joined(...[...labels].map(label => label.textContent));
            return joined(element.closest('label')?.textContent);
        };
        const nearbyText = (element: Element) => {
            const container = element.parentElement?.closest(CONTAINERS);
            const heading = container?.querySelector('h1, h2, h3, h4, h5, h6, legend, [role="heading"], caption');
            const previous = element.previousElementSibling;
            const parts = [
                previous && previous !== heading && !isInteractive(previous, roleOf(previous)) ? clean(previous.textContent, 60) : '',
                heading && heading !== element ? clean(heading.textContent, 100) : '',
            ];
            return joined(...new Set(parts));
        };
        const describedBy = (element: Element) => (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean)
            .map(id => document.getElementById(id)?.textContent ?? '').join(' ');
        const found: FindCandidate[] = [];
        eachElement((element) => {
            if (found.length >= MAX_CANDIDATES || SKIP_TAGS.has(element.tagName.toUpperCase())) return;
            const role = roleOf(element);
            const interactive = isInteractive(element, role);
            if (!interactive && role !== 'heading' && role !== 'img') return;
            let ancestor: Element | null = element;
            while (ancestor) {
                if (isHiddenSubtree(ancestor)) return;
                ancestor = ancestor.parentElement ?? (ancestor.getRootNode() instanceof ShadowRoot ? (ancestor.getRootNode() as ShadowRoot).host : null);
            }
            if (!isVisible(element)) return;
            const rect = element.getBoundingClientRect();
            const secret = element instanceof HTMLInputElement && element.type === 'password';
            const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : '';
            found.push({
                ref: refOf(element),
                role: role || (interactive ? 'button' : element.tagName.toLowerCase()),
                name: nameOf(element, role || 'button'),
                line: describe(element, role),
                interactive,
                inViewport: rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth,
                placeholder: attribute(element, 'placeholder'),
                label: labelText(element),
                title: attribute(element, 'title'),
                aria: joined(attribute(element, 'aria-label'), attribute(element, 'aria-description'), describedBy(element)),
                text: joined(ownText(element, 160)),
                nearby: nearbyText(element),
                type: element instanceof HTMLInputElement ? element.type : undefined,
                attributes: joined(element.id, attribute(element, 'name'), attribute(element, 'data-testid'), attribute(element, 'autocomplete')),
                value: !secret && value ? clean(value, 60) : undefined,
                href: element instanceof HTMLAnchorElement ? clean(element.getAttribute('href'), 120) : undefined,
            });
        });
        return { url: location.href, title: document.title, viewport, text: '', truncated: false, totalChars: 0, candidates: found };
    } else {
        const walk = (node: Element, depth: number) => {
            if (depth > maxDepth || SKIP_TAGS.has(node.tagName.toUpperCase())) return;
            if (isHiddenSubtree(node)) return;
            const role = roleOf(node);
            const interactive = isInteractive(node, role);
            const visible = isVisible(node);
            const shown = visible && (interactive || LANDMARKS.has(role));
            if (shown) push(`${'  '.repeat(depth)}${describe(node, role)}`);
            if (shown && interactive && role !== 'textbox' && role !== 'combobox' && node.children.length === 0 && !node.shadowRoot) return;
            const childDepth = depth + (shown ? 1 : 0);
            if (options.mode === 'all' && (!interactive || !shown)) {
                for (const child of node.childNodes) {
                    if (child.nodeType === Node.TEXT_NODE) {
                        const text = clean(child.textContent, 300);
                        const style = getComputedStyle(node);
                        if (text && style.visibility !== 'hidden' && style.visibility !== 'collapse') push(`${'  '.repeat(childDepth)}${text}`);
                    } else if (child instanceof Element) {
                        walk(child, childDepth);
                    }
                }
                if (node.shadowRoot) {
                    for (const child of node.shadowRoot.children) walk(child, childDepth);
                }
                return;
            }
            for (const child of node.children) walk(child, childDepth);
            if (node.shadowRoot) {
                for (const child of node.shadowRoot.children) walk(child, childDepth);
            }
        };
        const root = options.rootRef ? findRef(document, options.rootRef) : document.body ?? document.documentElement;
        if (!root) return { url: location.href, title: document.title, viewport, text: '', truncated: false, totalChars: 0, missingRef: true };
        walk(root, 0);
    }

    return {
        url: location.href,
        title: document.title,
        viewport,
        text: lines.join('\n'),
        truncated,
        totalChars: Math.max(0, total - 1),
    };
}

export interface ElementTarget {
    x: number;
    y: number;
    tag: string;
    editable: boolean;
    /** The center is outside the viewport even after scrolling, e.g. inside a clipped fixed sidebar. */
    offscreen: boolean;
}

/** Scrolls the element with this ref into view and returns its center in viewport CSS pixels. */
export function locateRef(ref: string): ElementTarget | null {
    const selector = `[data-sy-ref="${CSS.escape(ref)}"]`;
    // querySelectorAll does not enter open shadow roots, where SPA widgets often live.
    const walkRoot = (root: Document | ShadowRoot): Element | null => {
        const direct = root.querySelector(selector);
        if (direct) return direct;
        for (const host of root.querySelectorAll('*')) {
            if (!host.shadowRoot) continue;
            const inner = walkRoot(host.shadowRoot);
            if (inner) return inner;
        }
        return null;
    };
    const element = walkRoot(document);
    if (!element) return null;
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = element.getBoundingClientRect();
    const html = element as HTMLElement;
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.round(rect.top + rect.height / 2);
    return {
        x,
        y,
        tag: element.tagName.toLowerCase(),
        editable: html.isContentEditable || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement,
        offscreen: x < 0 || y < 0 || x >= innerWidth || y >= innerHeight,
    };
}

export function pageText(maxChars: number) {
    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD', 'META', 'LINK']);
    const parts: string[] = [];
    const walk = (node: Node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            const text = (node.textContent ?? '').trim();
            if (text) parts.push(text);
            return;
        }
        if (!(node instanceof Element)) return;
        if (SKIP.has(node.tagName.toUpperCase()) || node.getAttribute('aria-hidden') === 'true') return;
        const style = getComputedStyle(node);
        if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return;
        const visibleText = style.visibility !== 'hidden' && style.visibility !== 'collapse';
        for (const child of node.childNodes) {
            if (child.nodeType !== Node.TEXT_NODE || visibleText) walk(child);
        }
        if (node.shadowRoot) {
            for (const child of node.shadowRoot.children) walk(child);
        }
    };
    if (document.body) walk(document.body);
    const text = parts.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return {
        url: location.href,
        title: document.title,
        text: text.length > maxChars ? text.slice(0, maxChars).replace(/\n[^\n]*$/, '') : text,
        totalChars: text.length,
    };
}
