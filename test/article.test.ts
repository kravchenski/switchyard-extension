import { expect, test } from 'bun:test';
import { extractArticle } from '../src/content/article.ts';
import { parseHtml } from './html.ts';

const longParagraph = (topic: string) =>
    `<p>${topic} is explained here in detail, with enough words, commas, and context to look like real prose, which matters for scoring, readers, and search.</p>`;

test('reads the article element and keeps headings and list items', () => {
    const page = parseHtml(`
        <title>Tide tables | Coast News</title>
        <meta property="og:title" content="How tides work">
        <meta name="author" content="Ada Lovelace">
        <meta property="article:published_time" content="2026-03-01T10:00:00Z">
        <header class="site-header"><nav><a href="/">Home</a><a href="/world">World</a></nav></header>
        <div id="cookie-banner">We use cookies <a href="/privacy">Privacy</a></div>
        <article>
          <h1>How tides work</h1>
          ${longParagraph('The moon')}
          <h2>Spring tides</h2>
          <ul><li>Full moon</li><li>New moon</li></ul>
          <div class="ad-slot">Buy a boat now</div>
          <p hidden>Secret draft paragraph</p>
          <script>track()</script>
        </article>
        <aside>Most read: celebrity news</aside>
        <footer>Copyright Coast News</footer>
    `, 'https://news.example/tides');

    const article = extractArticle(page);

    expect(article.title).toBe('How tides work');
    expect(article.url).toBe('https://news.example/tides');
    expect(article.byline).toBe('Ada Lovelace');
    expect(article.published).toBe('2026-03-01T10:00:00Z');
    expect(article.text).toBe([
        '# How tides work',
        'The moon is explained here in detail, with enough words, commas, and context to look like real prose, which matters for scoring, readers, and search.',
        '## Spring tides',
        '- Full moon',
        '- New moon',
    ].join('\n'));
    expect(article.length).toBe(article.text.length);
    for (const noise of ['Home', 'cookies', 'Buy a boat', 'Secret', 'track', 'Most read', 'Copyright']) {
        expect(article.text).not.toContain(noise);
    }
});

test('without semantic markup picks the block with dense text over the link-heavy one', () => {
    const page = parseHtml(`
        <div class="wrapper">
          <div class="links">
            <a href="/a">A first link with a fairly long title, about things</a>
            <a href="/b">A second link with a fairly long title, about things</a>
            <a href="/c">A third link with a fairly long title, about things</a>
          </div>
          <div class="story">
            ${longParagraph('Photosynthesis')}
            ${longParagraph('Chlorophyll')}
            ${longParagraph('Light')}
          </div>
        </div>
    `);

    const article = extractArticle(page);

    expect(article.text).toContain('Photosynthesis is explained');
    expect(article.text).toContain('Light is explained');
    expect(article.text).not.toContain('first link');
});

test('falls back to the densest block when the main element is nearly empty', () => {
    const page = parseHtml(`
        <main><p>Loading</p></main>
        <div>${longParagraph('Gravity')}${longParagraph('Mass')}</div>
    `);

    expect(extractArticle(page).text).toContain('Gravity is explained');
});

test('uses the page title and time element when meta tags are missing', () => {
    const page = parseHtml(`
        <title>Plain page</title>
        <main>
          <p class="byline">By Grace Hopper</p>
          <time datetime="2025-12-24">Christmas Eve</time>
          ${longParagraph('Compilers')}
        </main>
    `);

    const article = extractArticle(page);

    expect(article.title).toBe('Plain page');
    expect(article.byline).toBe('By Grace Hopper');
    expect(article.published).toBe('2025-12-24');
});

test('an empty page yields empty text instead of failing', () => {
    const article = extractArticle(parseHtml('<title>Blank</title>'));

    expect(article).toEqual({ title: 'Blank', url: 'https://example.com/', text: '', length: 0 });
});

test('keeps the article header but drops the page header and landmark roles', () => {
    const page = parseHtml(`
        <header><a href="/">Coast News</a> Subscribe today for full coverage</header>
        <div role="navigation">Sections</div>
        <article>
          <header><h1>Rip currents</h1><p class="byline">By Rachel Carson</p></header>
          ${longParagraph('A rip current')}
          <div role="complementary">Related: surfing</div>
          <div class="comment-body share">Kept because it says body</div>
        </article>
    `);

    const article = extractArticle(page);

    expect(article.text.split('\n').slice(0, 2)).toEqual(['# Rip currents', 'By Rachel Carson']);
    expect(article.byline).toBe('By Rachel Carson');
    expect(article.text).toContain('Kept because it says body');
    for (const noise of ['Coast News', 'Sections', 'surfing']) expect(article.text).not.toContain(noise);
});

test('prefers the article body, then the longest article', () => {
    const teaser = '<article><p>Short teaser about another story.</p></article>';
    const story = `<article><h2>Long story</h2>${longParagraph('Erosion')}</article>`;
    expect(extractArticle(parseHtml(`${teaser}${story}`)).text).toStartWith('## Long story');
    const body = parseHtml(`<article><h1>Title outside</h1><div itemprop="articleBody">${longParagraph('Sediment')}</div></article>`);
    expect(extractArticle(body).text).toStartWith('Sediment is explained');
});

test('renders table rows as cells and list items that hold paragraphs', () => {
    const page = parseHtml(`
        <main>
          ${longParagraph('Tables')}
          <table><tr><th>Port</th><th>High tide</th></tr><tr><td>Lisbon</td><td>06:12</td></tr></table>
          <ol><li><p>Check the chart</p></li><li>Leave early<br>Come back</li></ol>
        </main>
    `);

    expect(extractArticle(page).text.split('\n').slice(1)).toEqual([
        'Port | High tide',
        'Lisbon | 06:12',
        '- Check the chart',
        '- Leave early',
        'Come back',
    ]);
});

test('ignores author meta tags that are only links', () => {
    const page = parseHtml(`
        <meta property="article:author" content="https://social.example/ada">
        <main><a rel="author" href="/ada">Ada Lovelace</a>${longParagraph('Engines')}</main>
    `);

    expect(extractArticle(page).byline).toBe('Ada Lovelace');
});

test('a landing page made of many short sections is read whole, not just its largest block', () => {
    const page = parseHtml(`
        <title>Bun</title>
        <section><h1>A fast all-in-one JavaScript runtime</h1><p>Bundle, install and run JavaScript and TypeScript, all in one tool.</p></section>
        <section><h2>Install</h2><p>Install Bun on macOS, Linux and Windows with one command.</p></section>
        <section><h2>Test runner</h2><p>Run Jest-compatible tests with snapshots, mocks and watch mode.</p></section>
        <section><h2>Package manager</h2><p>Install packages from npm many times faster than other clients.</p></section>
        <div><pre>import { s3, sql } from "bun", which reads files, queries tables, and signs urls, quickly, safely, everywhere, always, in one line, with no setup, at all</pre></div>
    `, 'https://bun.sh/');

    const text = extractArticle(page).text;

    expect(text).toContain('# A fast all-in-one JavaScript runtime');
    expect(text).toContain('## Test runner');
    expect(text).toContain('Install packages from npm');
});

test('keeps the space between words that markup splits into separate nodes', () => {
    const page = parseHtml('<article><h1>Bun is a fast<br>JavaScript runtime</h1><p>Use<!-- --> <code>bun install</code> <!-- -->or<!-- --> <code>bun test</code> in an existing Node.js project, today, with no changes, at all.</p></article>', 'https://bun.sh/');

    const text = extractArticle(page).text;

    expect(text).toContain('# Bun is a fast JavaScript runtime');
    expect(text).toContain('Use bun install or bun test in an existing');
});

test('drops dropdown menus that a stylesheet would hide, such as a language list inside main', () => {
    const page = parseHtml(`
        <main>
          <h1>Tide</h1>
          <div id="p-lang-btn" class="vector-dropdown mw-portlet-lang"><div class="vector-dropdown-content"><ul><li><a href="https://af.example/">Afrikaans</a></li><li><a href="https://de.example/">Deutsch</a></li></ul></div></div>
          ${longParagraph('The tide')}
        </main>
    `, 'https://wiki.example/Tide');

    const article = extractArticle(page);

    expect(article.text).not.toContain('Afrikaans');
    expect(article.text).toContain('The tide is explained here');
});
