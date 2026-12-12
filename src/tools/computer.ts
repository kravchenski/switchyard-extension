import { ensureSiteAllowed, webOrigin, type SiteGrant } from '../background/permissions.ts';
import { openedTabNotes, workTab, type WorkTab } from '../background/session.ts';
import { clickAt, dragBetween, hoverAt, insertText, locate, pressKeys, settle, viewportSize, wheelAt, type Point } from './input.ts';
import { isZoomShortcut, parseKeySequence, parseModifiers } from './keys.ts';
import { text, ToolError, type Args, type Tool, type ToolContext, type ToolResult } from './registry.ts';
import { screenshot, toViewport, zoom } from './screenshot.ts';

const ACTIONS = [
    'left_click', 'right_click', 'double_click', 'triple_click', 'type', 'key', 'scroll', 'scroll_to',
    'hover', 'left_click_drag', 'screenshot', 'zoom', 'wait',
] as const;

type Action = typeof ACTIONS[number];
type Handler = (tab: WorkTab, args: Args, context: ToolContext) => Promise<ToolResult>;

const SCROLL_TICK_PX = 100;
const SCROLL_DELTAS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;

const coordinate = { type: 'array', items: { type: 'number' }, description: '[x, y] in pixels of the latest screenshot (viewport CSS pixels if none was taken).' } as const;

function pair(value: unknown, name: string): [number, number] {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(item => typeof item === 'number' && Number.isFinite(item))) {
        throw new ToolError(`${name} must be [x, y]`);
    }
    return [value[0], value[1]];
}

function required(args: Args, name: string) {
    const value = args[name];
    if (typeof value !== 'string' || !value) throw new ToolError(`${args.action} needs ${name}`);
    return value;
}

function modifiersOf(args: Args) {
    if (typeof args.modifiers !== 'string') return 0;
    try {
        return parseModifiers(args.modifiers);
    } catch (error) {
        throw new ToolError((error as Error).message);
    }
}

async function target(grant: SiteGrant, args: Args): Promise<{ point: Point; label: string }> {
    if (typeof args.ref === 'string') {
        const found = await locate(grant, args.ref);
        return { point: found, label: `${args.ref} (${found.tag || 'element'})` };
    }
    if (args.coordinate !== undefined) {
        const point = await toViewport(grant.tabId, pair(args.coordinate, 'coordinate'));
        return { point, label: `(${point.x}, ${point.y})` };
    }
    throw new ToolError(`${args.action} needs coordinate or ref`);
}

function click(button: 'left' | 'right', count: number, verb: string): Handler {
    return async (tab, args, context) => {
        const modifiers = modifiersOf(args);
        const grant = await ensureSiteAllowed(tab, 'computer', `${verb} ${typeof args.ref === 'string' ? args.ref : 'at a point'}`, context);
        const { point, label } = await target(grant, args);
        await clickAt(grant, point, button, count, modifiers);
        await settle(tab);
        return text(`${verb}ed ${label}`);
    };
}

function pause(seconds: number, signal?: AbortSignal) {
    return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, seconds * 1000);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
        }, { once: true });
    });
}

const HANDLERS: Record<Action, Handler> = {
    left_click: click('left', 1, 'Click'),
    right_click: click('right', 1, 'Right-click'),
    double_click: click('left', 2, 'Double-click'),
    triple_click: click('left', 3, 'Triple-click'),
    async type(tab, args, context) {
        const value = required(args, 'text');
        const grant = await ensureSiteAllowed(tab, 'computer', `Type "${value.slice(0, 40)}"`, context);
        await insertText(grant, value);
        return text(`Typed ${value.length} characters`);
    },
    async key(tab, args, context) {
        const keys = required(args, 'text');
        let presses;
        try {
            presses = parseKeySequence(keys);
        } catch (error) {
            throw new ToolError((error as Error).message);
        }
        if (presses.some(isZoomShortcut)) throw new ToolError('Page zoom shortcuts are not allowed; they would break screenshot coordinates');
        const grant = await ensureSiteAllowed(tab, 'computer', `Press ${keys}`, context);
        const repeat = (args.repeat as number | undefined) ?? 1;
        await pressKeys(grant, presses, repeat);
        await settle(tab);
        return text(`Pressed ${keys}${repeat > 1 ? ` ${repeat} times` : ''}`);
    },
    async scroll(tab, args, context) {
        const direction = args.scroll_direction as keyof typeof SCROLL_DELTAS | undefined;
        if (!direction) throw new ToolError('scroll needs scroll_direction');
        const grant = await ensureSiteAllowed(tab, 'computer', `Scroll ${direction}`, context);
        const point = args.coordinate !== undefined || args.ref !== undefined
            ? (await target(grant, args)).point
            : await viewportSize(tab).then(size => ({ x: size.width / 2, y: size.height / 2 }));
        const ticks = (args.scroll_amount as number | undefined) ?? 3;
        const [unitX, unitY] = SCROLL_DELTAS[direction];
        await wheelAt(grant, point, unitX * ticks * SCROLL_TICK_PX, unitY * ticks * SCROLL_TICK_PX, modifiersOf(args));
        return text(`Scrolled ${direction} by ${ticks}`);
    },
    async scroll_to(tab, args, context) {
        const ref = required(args, 'ref');
        const grant = await ensureSiteAllowed(tab, 'computer', `Scroll ${ref} into view`, context);
        await locate(grant, ref);
        return text(`Scrolled ${ref} into view`);
    },
    async hover(tab, args, context) {
        const grant = await ensureSiteAllowed(tab, 'computer', 'Move the mouse over the page', context);
        const { point, label } = await target(grant, args);
        await hoverAt(grant, point);
        return text(`Hovering over ${label}`);
    },
    async left_click_drag(tab, args, context) {
        const from = await toViewport(tab.id, pair(args.start_coordinate, 'start_coordinate'));
        const to = await toViewport(tab.id, pair(args.coordinate, 'coordinate'));
        const grant = await ensureSiteAllowed(tab, 'computer', `Drag from (${from.x}, ${from.y}) to (${to.x}, ${to.y})`, context);
        await dragBetween(grant, from, to, modifiersOf(args));
        return text(`Dragged from (${from.x}, ${from.y}) to (${to.x}, ${to.y})`);
    },
    async screenshot(tab, _args, context) {
        return screenshot(await ensureSiteAllowed(tab, 'computer', 'Take a screenshot', context));
    },
    async zoom(tab, args, context) {
        const region = args.region;
        if (!Array.isArray(region) || region.length !== 4 || !region.every(item => typeof item === 'number')) throw new ToolError('zoom needs region [x0, y0, x1, y1]');
        return zoom(await ensureSiteAllowed(tab, 'computer', 'Take a zoomed screenshot', context), region as [number, number, number, number]);
    },
    async wait(_tab, args, context) {
        const seconds = (args.duration as number | undefined) ?? 1;
        await pause(seconds, context.signal);
        return text(`Waited ${seconds} s`);
    },
};

export const computer: Tool = {
    name: 'computer',
    description: [
        'Use the mouse and keyboard in a tab and take screenshots. Actions:',
        'left_click, right_click, double_click, triple_click (coordinate or ref; modifiers like "ctrl+shift" are held);',
        'type (text into the focused element); key (text: space-separated keys or combos such as "Enter", "ctrl+a Delete", "cmd+shift+t"; repeat runs it again; page zoom shortcuts are refused);',
        'scroll (scroll_direction, scroll_amount ticks 1-10, at coordinate or the viewport center); scroll_to (ref into view);',
        'hover (coordinate or ref); left_click_drag (start_coordinate to coordinate);',
        'screenshot (the viewport; reports its size); zoom (region [x0, y0, x1, y1] at full resolution); wait (duration seconds, up to 10).',
        'Prefer refs from read_page or find; take a screenshot before clicking by coordinate.',
        'Every action except wait needs the site approved by the user, asked once per site, and stops with an error if the tab moves to another site.',
        'Clicks, typing and keys into an embedded frame from a site that is not approved are refused, and screenshots paint such frames over.',
    ].join(' '),
    inputSchema: {
        type: 'object',
        properties: {
            action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
            tabId: { type: 'integer', description: 'Tab id from tabs_context.' },
            coordinate,
            ref: { type: 'string', description: 'Element ref from read_page or find, e.g. ref_12; used instead of coordinate.' },
            text: { type: 'string', description: 'Text for type, or keys for key.' },
            scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
            scroll_amount: { type: 'integer', minimum: 1, maximum: 10, description: 'Scroll wheel ticks (default 3).' },
            start_coordinate: { ...coordinate, description: 'Drag start [x, y] for left_click_drag.' },
            region: { type: 'array', items: { type: 'number' }, description: 'Rectangle [x0, y0, x1, y1] for zoom.' },
            duration: { type: 'number', minimum: 0, maximum: 10, description: 'Seconds to wait.' },
            repeat: { type: 'integer', minimum: 1, maximum: 100, description: 'How many times to press the keys (default 1).' },
            modifiers: { type: 'string', description: 'Keys held during a click or scroll, e.g. "ctrl", "shift", "ctrl+shift", "cmd".' },
            action_summary: { type: 'string', description: 'A few words on what this step does, shown to the user.' },
        },
        required: ['action', 'tabId'],
    },
    async run(args, context) {
        const tab = await workTab(args.tabId as number, context);
        if (args.action !== 'wait') webOrigin(tab.url);
        const result = await HANDLERS[args.action as Action](tab, args, context);
        const notes = await openedTabNotes();
        return notes.length ? { ...result, content: [...result.content, { type: 'text', text: notes.join('\n') }] } : result;
    },
};
