import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

type Theme = 'light' | 'dark';
type Shot = { page: 'sidepanel' | 'options'; scene: Scene; width: number; height: number };
type Scene = 'empty' | 'chat' | 'confirm';

const DIST = resolve('dist');

export async function extensionId(manifestPath = 'static/manifest.json') {
    const { key } = JSON.parse(await readFile(manifestPath, 'utf8')) as { key?: string };
    if (!key) return 'switchyard-shoot';
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Buffer.from(key, 'base64')));
    return [...digest.slice(0, 16)].map(byte => String.fromCharCode(97 + (byte >> 4)) + String.fromCharCode(97 + (byte & 15))).join('');
}
const SCENES: Shot[] = [
    { page: 'sidepanel', scene: 'empty', width: 400, height: 760 },
    { page: 'sidepanel', scene: 'chat', width: 400, height: 760 },
    { page: 'sidepanel', scene: 'confirm', width: 400, height: 760 },
    { page: 'sidepanel', scene: 'chat', width: 720, height: 760 },
    { page: 'options', scene: 'empty', width: 900, height: 1200 },
];

const PAGE_SHOT = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#f4f4f4"/><rect width="640" height="44" fill="#1f3a5f"/><rect x="40" y="80" width="560" height="260" rx="8" fill="#fff"/><rect x="64" y="108" width="220" height="18" fill="#333"/><rect x="64" y="148" width="240" height="34" rx="4" fill="#eee"/><rect x="336" y="148" width="240" height="34" rx="4" fill="#eee"/><rect x="64" y="280" width="140" height="36" rx="4" fill="#1f3a5f"/><rect x="0" y="352" width="640" height="48" fill="#222"/></svg>')}`;

const CHAT_EVENTS = [
    { type: 'user', text: 'Find the cheapest flight from Warsaw to Lisbon next Friday and put it in a table.', files: ['brief.pdf'] },
    { type: 'tool-start', id: 't0', name: 'tabs_context', args: '{"createIfEmpty":true}' },
    { type: 'tool-end', id: 't0', text: '{"currentTabId":812,"tabs":[{"tabId":812,"title":"New Tab","url":"chrome://newtab/","active":true}]}', images: [], isError: false },
    { type: 'tool-start', id: 't1', name: 'navigate', args: '{"url":"https://www.example.com/flights","tabId":812}' },
    { type: 'tool-end', id: 't1', text: '{"tabId":812,"url":"https://www.example.com/flights","title":"Flights"}', images: [], isError: false },
    { type: 'tool-start', id: 't5', name: 'computer', args: '{"tabId":812,"action":"screenshot"}' },
    { type: 'tool-end', id: 't5', text: 'Screenshot of tab 812', images: [PAGE_SHOT], isError: false },
    { type: 'tool-start', id: 't3', name: 'find', args: '{"tabId":812,"query":"departure date field"}' },
    { type: 'tool-end', id: 't3', text: '[ref_12] textbox "Departure date"', images: [], isError: false },
    { type: 'tool-start', id: 't2', name: 'computer', args: '{"tabId":812,"action":"left_click","ref":"ref_12","action_summary":"Open the date picker"}' },
    { type: 'tool-end', id: 't2', text: 'ref_12 could not be clicked: a cookie banner covers it', images: [], isError: true },
    { type: 'assistant', text: 'A cookie banner covers the form, so I will read the results page instead.' },
    { type: 'tool-start', id: 't4', name: 'get_page_text', args: '{"tabId":812}' },
    { type: 'tool-end', id: 't4', text: 'LOT 431 07:05 189 EUR', images: [], isError: false },
    { type: 'assistant', text: 'The cheapest option is **LOT 431** at 07:05.\n\n| Flight | Departs | Price |\n| --- | --- | --- |\n| LOT 431 | 07:05 | 189 EUR |\n| TAP 1243 | 12:40 | 214 EUR |\n\nSee `example.com/flights` for the full list.' },
    { type: 'question', id: 'q1', question: 'Should I book LOT 431?', options: ['Yes, book it', 'No, keep looking'], multiSelect: false },
];

export function chromeStub(scene: Scene, id = 'switchyard-shoot') {
    const events = scene === 'empty' ? [] : CHAT_EVENTS;
    const confirm = scene === 'confirm' ? { type: 'confirm', id: 'c1', request: { tool: 'click', summary: 'Allow Switchyard to click and type on www.example.com?', origin: 'https://www.example.com' } } : null;
    return `(() => {
  const messages = [
    { type: 'bridge', status: { enabled: true, connected: ${scene !== 'confirm'}, error: '' } },
    { type: 'models', models: ['agent', 'auto', 'deepseek-chat', 'moonshotai/kimi-k2.6', 'z-ai/glm-5', 'qwen/qwen3.5-397b'] },
    { type: 'transcript', events: ${JSON.stringify(events)}, running: false },
    ${confirm ? JSON.stringify(confirm) : 'null'},
  ].filter(Boolean);
  const listeners = [];
  const port = {
    onMessage: { addListener: (fn) => { listeners.push(fn); setTimeout(() => messages.forEach((m) => fn(m)), 0); } },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {},
    disconnect: () => {},
  };
  const settings = { gatewayUrl: 'http://127.0.0.1:3260', apiKey: '', model: 'agent', askBeforeActing: true, bridgeEnabled: true, bridgeAutoApprove: false };
  globalThis.chrome = {
    runtime: {
      id: ${JSON.stringify(id)},
      connect: () => port,
      openOptionsPage: () => {},
      sendMessage: async (m) => m.type === 'bridge-status' ? { enabled: true, connected: true } : { models: messages[1].models },
      onMessage: { addListener: () => {} },
    },
    storage: { local: { get: async () => ({ settings }), set: async () => {} }, onChanged: { addListener: () => {} } },
  };
})();`;
}

async function serve(scene: Scene) {
    const id = await extensionId();
    return Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        async fetch(request) {
            const name = new URL(request.url).pathname.slice(1) || 'sidepanel.html';
            if (name === 'chrome-stub.js') return new Response(chromeStub(scene, id), { headers: { 'content-type': 'text/javascript' } });
            const path = resolve(DIST, name);
            if (!path.startsWith(DIST)) return new Response('', { status: 404 });
            const file = Bun.file(path);
            if (!(await file.exists())) return new Response('', { status: 404 });
            if (name.endsWith('.html')) {
                const html = (await readFile(path, 'utf8')).replace('<head>', '<head><script src="chrome-stub.js"></script>');
                return new Response(html, { headers: { 'content-type': 'text/html' } });
            }
            return new Response(file);
        },
    });
}

async function shoot(browser: string, out: string, shot: Shot, theme: Theme) {
    const server = await serve(shot.scene);
    const file = join(out, `${shot.page}-${shot.scene}-${shot.width}-${theme}.png`);
    const profile = join(out, '.profile');
    const run = Bun.spawn([
        browser, '--headless', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
        `--user-data-dir=${profile}`, '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1',
        `--blink-settings=preferredColorScheme=${theme === 'dark' ? 0 : 1}`,
        '--virtual-time-budget=3000', `--window-size=${shot.width},${shot.height}`, `--screenshot=${file}`,
        `http://127.0.0.1:${server.port}/${shot.page}.html`,
    ], { stdout: 'ignore', stderr: 'ignore' });
    await run.exited;
    server.stop(true);
    return file;
}

if (import.meta.main) {
    const out = resolve(process.argv[2] ?? 'shots');
    const browser = process.env.CHROMIUM ?? 'chromium';
    await Bun.spawn(['bun', 'run', 'scripts/build.ts'], { stdout: 'ignore' }).exited;
    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    for (const shot of SCENES) {
        for (const theme of ['light', 'dark'] as const) console.log(await shoot(browser, out, shot, theme));
    }
    await rm(join(out, '.profile'), { recursive: true, force: true });
}
