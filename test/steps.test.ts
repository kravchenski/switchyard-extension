import { expect, test } from 'bun:test';
import { stepLabel, stepsTitle } from '../src/sidepanel/steps.ts';

test('names a step by its tool and its most telling argument', () => {
    expect(stepLabel('navigate', '{"url":"https://www.example.com/flights?from=WAW"}')).toBe('Navigate  example.com/flights?from=WAW');
    expect(stepLabel('type', '{"ref":"ref_4","text":"Lisbon"}')).toBe('Type  Lisbon');
    expect(stepLabel('find', '{"query":"cheapest flight"}')).toBe('Find  cheapest flight');
    expect(stepLabel('get_page_text', '{}')).toBe('Get page text');
    expect(stepLabel('click', 'not json')).toBe('Click');
});

test('titles a group of steps by what they did', () => {
    expect(stepsTitle(['navigate', 'navigate'])).toBe('Navigate · 2 steps');
    expect(stepsTitle(['navigate', 'click', 'type', 'click'])).toBe('Navigate, click, type · 4 steps');
});
