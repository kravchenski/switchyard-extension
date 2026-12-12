import { expect, test } from 'bun:test';
import { stepLabel, stepsTitle } from '../src/sidepanel/steps.ts';

const label = (name: string, args: unknown) => stepLabel(name, JSON.stringify(args));

test('computer steps show the action_summary when there is one', () => {
    expect(label('computer', { action: 'left_click', ref: 'ref_12', action_summary: 'Open the search box' })).toBe('Open  the search box');
    expect(label('form_input', { ref: 'ref_4', value: 'Lisbon', action_summary: 'Fill in the city' })).toBe('Fill  in the city');
});

test('computer steps otherwise read as their action', () => {
    expect(label('computer', { action: 'left_click', ref: 'ref_12' })).toBe('Click  ref_12');
    expect(label('computer', { action: 'left_click', coordinate: [10, 20] })).toBe('Click  10, 20');
    expect(label('computer', { action: 'double_click', ref: 'ref_1' })).toBe('Double-click  ref_1');
    expect(label('computer', { action: 'type', text: 'Lisbon' })).toBe('Type  Lisbon');
    expect(label('computer', { action: 'key', text: 'ctrl+a' })).toBe('Press  ctrl+a');
    expect(label('computer', { action: 'screenshot' })).toBe('Screenshot');
    expect(label('computer', { action: 'scroll', scroll_direction: 'down' })).toBe('Scroll  down');
    expect(label('computer', { action: 'scroll_to', ref: 'ref_3' })).toBe('Scroll to  ref_3');
    expect(label('computer', { action: 'hover', ref: 'ref_2' })).toBe('Hover  ref_2');
    expect(label('computer', { action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [5, 5] })).toBe('Drag');
    expect(label('computer', { action: 'zoom', region: [0, 0, 10, 10] })).toBe('Zoom');
    expect(label('computer', { action: 'wait', duration: 2 })).toBe('Wait  2 s');
});

test('page and tab tools get short labels', () => {
    expect(label('navigate', { url: 'https://www.example.com/flights?from=WAW' })).toBe('Open  example.com/flights?from=WAW');
    expect(label('navigate', { url: 'back', tabId: 1 })).toBe('Go back');
    expect(label('read_page', { tabId: 1 })).toBe('Read page');
    expect(label('find', { tabId: 1, query: 'cheapest flight' })).toBe('Find  cheapest flight');
    expect(label('get_page_text', { tabId: 1 })).toBe('Read text');
    expect(label('tabs_context', {})).toBe('Check tabs');
    expect(label('tabs_create', { url: 'https://shop.example/' })).toBe('New tab  shop.example');
    expect(label('tabs_close', { tabIds: [1, 2] })).toBe('Close tabs');
    expect(label('form_input', { ref: 'ref_4', value: 'Lisbon' })).toBe('Set  ref_4');
    expect(label('browser_batch', { actions: [{}, {}, {}] })).toBe('Run  3 actions');
    expect(label('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' })).toBe('Upload  /tmp/cv.pdf');
});

test('falls back to the tool name when the arguments are unreadable', () => {
    expect(stepLabel('computer', 'not json')).toBe('Computer');
    expect(stepLabel('use_skill', '{"name":"resume"}')).toBe('Use skill  resume');
});

test('titles a group of steps by what they did', () => {
    expect(stepsTitle(['Open', 'Open'])).toBe('Open · 2 steps');
    expect(stepsTitle(['Open', 'Click', 'Type', 'Click'])).toBe('Open, click, type · 4 steps');
});

test('web steps read like a web search', () => {
    expect(stepLabel('web_search', '{"query":"tide tables lisbon","max_results":5}')).toBe('Searched the web  tide tables lisbon');
    expect(stepLabel('web_fetch', '{"urls":["https://www.ipma.pt/en/maritima/mares/"]}')).toBe('Read  ipma.pt');
    expect(stepLabel('web_fetch', '{"urls":["https://a.example/","https://b.example/","https://c.example/"]}')).toBe('Read  3 pages');
    expect(stepLabel('web_fetch', '{}')).toBe('Read');
});

test('a group of only web steps is titled as a web search', () => {
    expect(stepsTitle(['Searched the web', 'Read', 'Searched the web'])).toBe('Searched the web · 3 steps');
    expect(stepsTitle(['Searched the web', 'Click'])).toBe('Searched the web, click · 2 steps');
});
