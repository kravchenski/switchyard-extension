import { expect, test } from 'bun:test';
import { stepLabel, stepsTitle } from '../src/sidepanel/steps.ts';

const label = (name: string, args: unknown) => stepLabel(name, JSON.stringify(args));

test('computer steps show the action_summary when there is one', () => {
    expect(label('computer', { action: 'left_click', ref: 'ref_12', action_summary: 'Open the search box' })).toBe('Open  the search box');
    expect(label('form_input', { ref: 'ref_4', value: 'Lisbon', action_summary: 'Fill in the city' })).toBe('Fill  in the city');
});

test('computer steps otherwise say what was done, without refs or coordinates', () => {
    expect(label('computer', { action: 'left_click', ref: 'ref_12' })).toBe('Clicked');
    expect(label('computer', { action: 'left_click', coordinate: [10, 20] })).toBe('Clicked');
    expect(label('computer', { action: 'right_click', ref: 'ref_1' })).toBe('Right-clicked');
    expect(label('computer', { action: 'double_click', ref: 'ref_1' })).toBe('Double-clicked');
    expect(label('computer', { action: 'triple_click', ref: 'ref_1' })).toBe('Triple-clicked');
    expect(label('computer', { action: 'type', text: 'Lisbon' })).toBe('Typed');
    expect(label('computer', { action: 'key', text: 'Return' })).toBe('Pressed  Return');
    expect(label('computer', { action: 'screenshot' })).toBe('Captured page');
    expect(label('computer', { action: 'scroll', scroll_direction: 'down' })).toBe('Scrolled  down');
    expect(label('computer', { action: 'scroll_to', ref: 'ref_3' })).toBe('Scrolled');
    expect(label('computer', { action: 'hover', ref: 'ref_2' })).toBe('Hovered');
    expect(label('computer', { action: 'left_click_drag', start_coordinate: [1, 1], coordinate: [5, 5] })).toBe('Dragged');
    expect(label('computer', { action: 'zoom', region: [0, 0, 10, 10] })).toBe('Zoomed in');
    expect(label('computer', { action: 'wait', duration: 3 })).toBe('Waited  3 seconds');
    expect(label('computer', { action: 'wait', duration: 1 })).toBe('Waited  1 second');
});

test('page and tab tools say what was done', () => {
    expect(label('navigate', { url: 'https://www.example.com/flights?from=WAW' })).toBe('Opened  example.com/flights?from=WAW');
    expect(label('navigate', { url: 'back', tabId: 1 })).toBe('Went back');
    expect(label('read_page', { tabId: 1 })).toBe('Read page');
    expect(label('find', { tabId: 1, query: 'cheapest flight' })).toBe('Found  \u201ccheapest flight\u201d');
    expect(label('get_page_text', { tabId: 1 })).toBe('Read text');
    expect(label('tabs_context', {})).toBe('Checked tabs');
    expect(label('tabs_create', { url: 'https://shop.example/' })).toBe('Opened new tab  shop.example');
    expect(label('tabs_close', { tabIds: [1, 2] })).toBe('Closed tabs');
    expect(label('form_input', { ref: 'ref_4', value: 'Lisbon' })).toBe('Filled in a field');
    expect(label('browser_batch', { actions: [{}, {}, {}] })).toBe('Ran  3 actions');
    expect(label('upload_file', { ref: 'ref_1', filePath: '/tmp/cv.pdf' })).toBe('Uploaded  cv.pdf');
    expect(label('create_file', { name: 'letter.md', content: 'x' })).toBe('Created  letter.md');
    expect(label('ask_user', { question: 'Notice period?' })).toBe('Asked  Notice period?');
});

test('falls back to the tool name when the arguments are unreadable', () => {
    expect(stepLabel('computer', 'not json')).toBe('Computer');
    expect(stepLabel('use_skill', '{"name":"resume"}')).toBe('Used skill  resume');
});

test('titles a group by the actions it took', () => {
    expect(stepsTitle(['Opened', 'Opened'])).toBe('Used the browser (2 actions)');
    expect(stepsTitle(['Opened', 'Clicked', 'Typed', 'Clicked'])).toBe('Used the browser (4 actions)');
    expect(stepsTitle(['Opened'])).toBe('Used the browser (1 action)');
});

test('web steps read like a web search', () => {
    expect(stepLabel('web_search', '{"query":"tide tables lisbon","max_results":5}')).toBe('Searched the web  tide tables lisbon');
    expect(stepLabel('web_fetch', '{"urls":["https://www.ipma.pt/en/maritima/mares/"]}')).toBe('Read  ipma.pt');
    expect(stepLabel('web_fetch', '{"urls":["https://a.example/","https://b.example/","https://c.example/"]}')).toBe('Read  3 pages');
    expect(stepLabel('web_fetch', '{}')).toBe('Read');
});

test('a group of only web steps is titled as a web search', () => {
    expect(stepsTitle(['Searched the web', 'Read', 'Searched the web'])).toBe('Searched the web (3 actions)');
    expect(stepsTitle(['Searched the web', 'Clicked'])).toBe('Used the browser (2 actions)');
});
