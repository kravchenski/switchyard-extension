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

test('web steps read like a web search', () => {
    expect(stepLabel('web_search', '{"query":"tide tables lisbon","max_results":5}')).toBe('Searched the web  tide tables lisbon');
    expect(stepLabel('web_fetch', '{"urls":["https://www.ipma.pt/en/maritima/mares/"]}')).toBe('Read  ipma.pt');
    expect(stepLabel('web_fetch', '{"urls":["https://a.example/","https://b.example/","https://c.example/"]}')).toBe('Read  3 pages');
    expect(stepLabel('web_fetch', '{}')).toBe('Read');
});

test('a group of only web steps is titled as a web search', () => {
    expect(stepsTitle(['web_search', 'web_fetch', 'web_search'])).toBe('Searched the web · 3 steps');
    expect(stepsTitle(['web_search', 'click'])).toBe('Web search, click · 2 steps');
});
