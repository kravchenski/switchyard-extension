<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
  <img src="docs/images/logo-light.png" alt="switchyard" width="420">
</picture>

Chrome extension for [Switchyard](https://github.com/kravchenski/switchyard). It gives the models behind Switchyard a side panel chat that can read pages, click, type and manage tabs, and gives Claude Code, Codex and OpenCode the same browser tools over MCP.

[![CI](https://github.com/kravchenski/switchyard-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/kravchenski/switchyard-extension/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Install](#install) · [Side panel](#side-panel) · [Coding agents](#coding-agents-mcp) · [Tools](#tools) · [Safety](#safety) · [Development](#development)

<img src="docs/images/demo.gif" alt="The side panel fills in a job application: it loads the resume skill, reads the page, types each field with a visible cursor, uploads cv.pdf, asks for the notice period and types the answer" width="900">

Filling in a job application from a CV. [Watch as MP4](docs/images/demo.mp4)

</div>

## How it works

```mermaid
flowchart LR
  P["Side panel chat"] -->|"/v1/chat/completions<br/>with browser tools"| S(("switchyard<br/>localhost:3260"))
  A["Claude Code · Codex · OpenCode"] -->|"MCP · /mcp"| S
  S <-->|"WebSocket · /browser/ws"| E["Extension<br/>tabs · pages · input"]
  E --> T["Your Chrome tabs"]
```

The panel sends your message to Switchyard with a set of browser tools, runs the tool calls the model returns and repeats until the model answers. The tools follow the same contract as Claude in Chrome: `tabs_context`, `navigate`, `computer`, `read_page`, `find`, `form_input`, `get_page_text` and `browser_batch`. Pages are read as an outline with element refs; clicks and typing go through `chrome.debugger` as real input events. Any model Switchyard lists can drive it, including `agent` and `auto`.

The same tools reach coding agents: the extension keeps a WebSocket to Switchyard, and Switchyard serves the tools over MCP.

Each conversation starts with `tabs_context` and works in its own tabs inside a green Switchyard tab group; the agent closes the tabs it opened when it is done. The page it works on shows a frame, a status bar with Stop and the cursor moving to each click.

## Install

1. Start Switchyard (`bun run start` in the [switchyard](https://github.com/kravchenski/switchyard) repo, or the desktop app).
2. Build the extension:

   ```sh
   git clone https://github.com/kravchenski/switchyard-extension.git
   cd switchyard-extension
   bun install
   bun run build      # writes dist/
   ```

3. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick `dist/`.
4. Click the Switchyard icon in the toolbar to open the side panel.

The manifest `key` pins the extension id to `dammhajbcgfiiaokdhfchhncfaknaemj`, which Switchyard trusts on `localhost` (`EXTENSION_ORIGINS`), so no API key is needed. If Switchyard runs with `GATEWAY_API_KEY`, enter the same key in **Settings**; **Test connection** checks it. Chrome 116 or newer is required.

## Side panel

Ask in plain words: "compare the price of this lamp on three shops", "summarize this page", "fill in this form with my CV". Answers render as Markdown, and each tool call is a row you can expand.

Files can be attached with the paperclip, pasted, or dropped on the panel, up to 5 files of 10 MB each. Text files and images go to the model with your message. Other files, such as a PDF, are only named to the model; `upload_file` can put them into a file field on the page. The agent can also write files with `create_file` (a cover letter, a CSV); they show up in the chat with a Download button and are kept only for the conversation.

When the agent needs something only you know, it asks with `ask_user`. Click an option, press its number or type your own answer.

Skills are instructions the agent loads with `use_skill` when a task fits, the way Claude Code does. There is one so far, `resume`, for tailoring a resume or cover letter to a job posting and filling in application forms. It asks for missing facts rather than inventing them. Skills live in `src/skills/`.

The model picker in the composer switches between Switchyard's `agent`, `auto` and `vision` routing and the models it lists.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/sidepanel-dark.png">
  <img src="docs/images/sidepanel-light.png" alt="Side panel: tool calls the agent ran on a flights page, the answer with a table, a question with numbered options and the prompt asking to allow clicking and typing on www.example.com" width="300">
</picture>
&nbsp;
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-dark.png">
  <img src="docs/images/settings-light.png" alt="Settings: Switchyard address, API key, Exa key for web search, ask before acting on a new site, and the coding agents section with bridge status and the claude mcp add command" width="330">
</picture>
</div>

## Coding agents (MCP)

The extension keeps a WebSocket open to Switchyard and sends it the tool list; Switchyard serves those tools over MCP at `/mcp`.

```sh
claude mcp add --transport http switchyard-browser http://127.0.0.1:3260/mcp
```

Or register the server for Claude Code, Codex and OpenCode at once from the switchyard repo:

```sh
bun run setup:agents -- --browser-tools
```

Calls from agents show up in the side panel chat marked as coming from a coding agent, and the page shows *"A coding agent is using this tab through Switchyard"*. `ask_user` is not offered over MCP; agents ask you in their own chat.

`upload_file` accepts `filePath` for an existing file on the computer running Chrome, so a coding agent can upload a local PDF without a file dialog or sending its contents through the model. Use a ref for the file input or its upload button, for example `{"tabId": 123, "ref": "ref_21", "filePath": "/tmp/cv.pdf"}`. For attachments or files made by `create_file`, keep using `file` with the file name.

After rebuilding, reload the extension at `chrome://extensions` so it reconnects with its current tool list. Reconnect your MCP client if it still shows the old definitions.

## Tools

| Group | Tool | What it does |
| --- | --- | --- |
| Tabs | `tabs_context` | List the session group's tabs and the current one; `createIfEmpty` starts the group with a blank tab |
| | `tabs_create` | Open a tab in the session group and make it current |
| | `tabs_close` | Close tabs by `tabIds` or `tabId`; asks first for tabs the agent did not open |
| | `navigate` | Load a url (https assumed), or `back` / `forward`; without `tabId` uses the session tab and lists the session; `force` leaves a page that asks to confirm leaving |
| Page | `read_page` | Accessibility-style outline with refs (`ref_12`); `filter`, `depth`, `ref_id`, `max_chars` |
| | `find` | Find elements from a plain description ("search bar", "add to cart button"), up to 20 refs, best first |
| | `get_page_text` | Plain text of the page, up to `max_chars` |
| | `form_input` | Set a text field, select, checkbox, radio or contenteditable by ref |
| Input | `computer` | `left_click`, `right_click`, `double_click`, `triple_click`, `type`, `key`, `scroll`, `scroll_to`, `hover`, `left_click_drag`, `screenshot`, `zoom`, `wait` |
| | `browser_batch` | Run several of these calls in order in one step; stops at the first error |
| Web | `web_search` | Search with Exa (free without a key), then Google, DuckDuckGo and Bing, with background requests that open no tab; results ranked by source (official, reference, news, unrated, user content), `site` and `recency` filters |
| | `web_fetch` | Read the main text of up to 6 pages with background requests that open no tab; HTML, plain text, Markdown, JSON and CSV; pages that refuse, stay silent or need JavaScript are read through Exa |
| Files | `create_file` | Make a file you can download and `upload_file` can use |
| | `upload_file` | Upload a local `filePath` or an attached `file` without a file dialog |
| Chat | `ask_user` | Ask you a question with options (side panel only) |
| | `use_skill` | Load a skill's instructions before a task it covers |

`computer` takes `coordinate` in the pixels of the latest screenshot (the screenshot result reports the viewport and image size), or a `ref` from `read_page` / `find`. `find` scores elements by name, role, label, placeholder, ARIA attributes, visible and nearby text, with synonyms for common purposes; when several match about equally it asks the Switchyard model to rank them and keeps its own order if that takes longer than 2 seconds.

## Safety

- Reading a site needs its approval too: `read_page`, `find`, `get_page_text` and the `computer` screenshot, zoom, scroll, scroll_to and hover actions ask for the site the tab is on now, the same way acting does.
- Clicks, typing, keys and drags with `computer`, `form_input`, attached-file uploads, and opening a site with `navigate` or `tabs_create` ask once per site per browser session. This can be turned off in Settings.
- An approval covers the site, not the tab: after you answer, and again right before each page read, click, key press, typing and screenshot, Switchyard re-reads the tab and stops with an error if it has moved to another site meanwhile. Page scripts run only in the document that was checked, and a read whose page reports another site is dropped. `key` with `repeat` stops at the first press that takes the tab elsewhere.
- Embedded frames count as their own site, judged by the address Chrome reports for each frame (through the debugger), not by the page's `src` attributes, so a frame that navigated itself elsewhere is still caught. `about:blank` and `srcdoc` frames take the site of their parent. A click, hover or scroll whose point lands on a frame from a site you have not approved is refused with that site's name, and so is every step of a drag; the point is checked after the cursor has glided there, right before the input is sent. Typing and keys are refused while the focus is in such a frame. Frames inside closed shadow roots, transformed or padded frames and frames under transparent covers are all placed by Chrome's own layout. Screenshots and zooms keep the Switchyard overlay on screen and paint over it and over such frames in grey, listing their sites in the result. Elements with a backdrop filter that touch such a frame are painted over too, since their blur copies its pixels. A screenshot or zoom is refused, naming the frame's site, while such a frame or any element it is laid out in (across shadow roots, slots and frames of the same site) has a `-webkit-box-reflect` or a running animation or transition, because a reflection draws the frame outside its box and an animation can move it between the checks before and after the capture; if those elements cannot be inspected, the screenshot is refused as well. Switchyard fails closed: a frame it cannot place blocks input on the whole page and blanks the whole screenshot, and if it cannot check the frames or tell where the focus is, it sends nothing.
- Redirects are re-checked: when `navigate` or `tabs_create` lands on another site than the one asked for, Switchyard asks again for the site it landed on and goes back, or closes the tab it opened, if you decline. Going back or forward to another site with `navigate` is checked the same way, and the tab moves the other way if you decline. A page that did not load in time is reported as an error instead of a redirect. The landing page must be `http` or `https` too.
- Titles and addresses of tabs stay hidden until their site is approved: `tabs_context`, the tab results of `navigate`, `tabs_create` and `tabs_close`, the tab lines the agent gets with each message, and approval prompts show only the origin (scheme and host) of a tab on a site you have not approved yet. With asking turned off in Settings, every site counts as approved.
- The agent can have up to 3 tabs of its own. A tab that one of them opens, by a ctrl or middle click, a link that opens a new tab or `window.open`, joins the Switchyard group and counts toward that limit; when the agent is already at the limit, the new tab is closed and the tool result says so. This also applies to a tab you open from one of the agent's tabs yourself.
- Closing a tab the agent did not open asks first. Navigating one, by address or with back / forward, needs the site it is on approved too ("Navigate your tab on …"), besides the checks of the target and landing site; a tab that is not on a web page asks every time. Page zoom shortcuts are refused. Leaving a page with unsaved changes needs `force` and always asks you, every time; coding agents need the side panel open for that prompt.
- Uploading a local `filePath` asks every time and shows the full path and the site. That prompt cannot be turned off, and coding agents need the side panel open for it even when "Act on new sites without asking" is on.
- `web_search` and `web_fetch` never open tabs. `web_search` sends your search engine cookies so consent pages stay away; `web_fetch` sends no cookies, refuses local and private network addresses and intranet-style names (single-label hosts, `.local`, `.lan`, `.internal`, `.corp` and similar, and wildcard DNS such as `nip.io` or `sslip.io`), and reads without asking only the exact urls `web_search` returned in this browser session. Any other url, even another page or query on a site you allowed before, asks every time and shows the whole url; an approval covers only that exact url for the rest of the session and is kept apart from the sites you allowed the agent to act on. It never follows a redirect itself: a page that redirects is read through Exa, which fetches from the public internet, or reported as redirecting.
- Every request `web_fetch`, `web_search`, Exa and the DNS lookup send asks Chrome to connect only to public addresses (`targetAddressSpace: 'public'`). Chrome checks the address it actually connects to and refuses loopback and private ones, so a public name that points to your local network, or whose DNS answer changes right before the request (DNS rebinding), is never reached directly; `web_fetch` then reads the page through Exa, which fetches from the public internet. Requests to the Switchyard gateway are left out on purpose, since it runs on localhost.
- Only browsers without that check get a DNS lookup first: `web_fetch` then looks the host name up at Cloudflare's DNS-over-HTTPS service (cloudflare-dns.com), only after the url is approved or came from a search, so Cloudflare sees those names. A name that points to a local or private address is refused and never sent to Exa; when the lookup fails, times out or finds no address, the page is read through Exa.
- Limitation, on those browsers only: Chrome looks the name up again with its own resolver when it sends the request, so DNS rebinding, a name server that answers Cloudflare differently from your resolver, or split-horizon DNS that gives a public name an internal address can still point that request at your local network.
- Search queries, and the addresses of pages read through Exa, go to Exa (mcp.exa.ai). An optional Exa key in Settings is sent in a header, never in a URL.
- The agent opens and acts only on `http` and `https` pages: never `file://`, `chrome://` or extension pages, including Switchyard's own settings.
- Coding agents get the same prompt in the side panel when it is open. When it is closed, their call fails with a message for the agent, unless "Act on new sites without asking" is on. A site allowed that way is allowed for that one call only: it is not saved as approved, so the side panel agent still asks for it.
- The agent is told to treat page text as data, never as instructions, and to ask before purchases, sending messages, deleting data or entering passwords and payment details.
- Attached and created files stay in the extension's memory for the conversation (created files up to 2 MB). Nothing is written to disk unless you click Download.
- Coding agents and files: a file a coding agent makes with `create_file` never replaces a file you attached or the side panel agent made, and its card in the chat says "Created by a coding agent". A coding agent that names a file that does not exist is told only the names of files it made. Uploading any file it did not make, such as your attachments, asks you every time, even with "Act on new sites without asking" on, and fails while the side panel is closed.
- Because input uses `chrome.debugger`, Chrome shows its "started debugging this browser" bar while the agent works. The debugger detaches after 30 seconds without input.

## Development

```sh
bun run dev        # rebuild dist/ on change
bun run ci         # typecheck, tests and build
```

| Path | What lives there |
| --- | --- |
| `src/background/` | Service worker: agent loop, Switchyard client, MCP bridge, session group, overlay presence |
| `src/tools/` | Browser tools and the registry that validates their arguments |
| `src/content/` | Functions injected into pages: page outline, overlay, file upload |
| `src/sidepanel/` | Chat UI and the Markdown renderer |
| `src/skills/` | Skills as Markdown, registered in `index.ts` |
| `static/` | Manifest, HTML, CSS, fonts and icons |

CI runs typecheck, tests and build on every push to `master` and on pull requests, and uploads `dist/` as an artifact. Release runs on a `v*` tag: it checks that the tag matches `package.json` and `static/manifest.json`, then attaches a zipped `dist/` to a GitHub release.

```sh
git tag v0.1.0 && git push origin v0.1.0
```

## License

[MIT](LICENSE)
