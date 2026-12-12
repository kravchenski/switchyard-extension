import { expect, test } from 'bun:test';
import { bridgeDecision } from '../src/background/permissions.ts';
import { isScriptable } from '../src/background/session.ts';
import { navigationUrl } from '../src/tools/tabs.ts';

test('opens only web addresses', () => {
    expect(navigationUrl('example.com/flights')).toBe('https://example.com/flights');
    expect(navigationUrl('http://127.0.0.1:3000/')).toBe('http://127.0.0.1:3000/');
    for (const url of ['javascript:alert(1)', 'file:///home/me/.env', 'chrome-extension://abc/options.html', 'chrome://settings', 'data:text/html,<b>x</b>', 'view-source:https://example.com']) {
        expect(() => navigationUrl(url)).toThrow();
    }
});

test('does not read local files or browser pages', () => {
    expect(isScriptable('https://example.com/')).toBe(true);
    expect(isScriptable('file:///home/me/.env')).toBe(false);
    expect(isScriptable('chrome-extension://abc/options.html')).toBe(false);
});

test('auto-approve never covers requests that need a person', () => {
    expect(bridgeDecision({ sensitive: false }, { panelOpen: false, autoApprove: true })).toBe('allow');
    expect(bridgeDecision({ sensitive: true }, { panelOpen: false, autoApprove: true })).toBe('refuse');
    expect(bridgeDecision({ sensitive: true }, { panelOpen: true, autoApprove: true })).toBe('ask');
    expect(bridgeDecision({}, { panelOpen: false, autoApprove: false })).toBe('refuse');
});
