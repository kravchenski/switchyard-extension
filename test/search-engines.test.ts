import { describe, expect, test } from 'bun:test';
import { ENGINES, type EngineName } from '../src/tools/search-engines.ts';
import { parseHtml } from './html.ts';

function engine(name: EngineName) {
    return ENGINES.find(candidate => candidate.name === name)!;
}

describe('search urls', () => {
    test('tries Google, then DuckDuckGo, then Bing', () => {
        expect(ENGINES.map(candidate => candidate.name)).toEqual(['google', 'duckduckgo', 'bing']);
    });

    test('Google gets the site filter in the query, the result count and the recency filter', () => {
        const url = new URL(engine('google').request({ query: 'tide tables', maxResults: 12, site: 'noaa.gov', recency: 'week' }).url);
        expect(url.origin + url.pathname).toBe('https://www.google.com/search');
        expect(url.searchParams.get('q')).toBe('tide tables site:noaa.gov');
        expect(url.searchParams.get('num')).toBe('12');
        expect(url.searchParams.get('tbs')).toBe('qdr:w');
    });

    test('Google without filters sends only the query and count', () => {
        const url = new URL(engine('google').request({ query: 'tides', maxResults: 8 }).url);
        expect(url.searchParams.get('q')).toBe('tides');
        expect(url.searchParams.has('tbs')).toBe(false);
    });

    test('DuckDuckGo HTML and Bing get their own recency parameters', () => {
        const duck = engine('duckduckgo').request({ query: 'tides', maxResults: 8, recency: 'day', site: 'example.org' });
        expect(duck).toEqual({ url: 'https://html.duckduckgo.com/html/', form: { q: 'tides site:example.org', df: 'd' } });
        expect(engine('duckduckgo').request({ query: 'tides', maxResults: 8 }).form).toEqual({ q: 'tides' });
        const bing = new URL(engine('bing').request({ query: 'tides', maxResults: 8, recency: 'month' }).url);
        expect(bing.origin + bing.pathname).toBe('https://www.bing.com/search');
        expect(bing.searchParams.get('filters')).toBe('ex1:"ez3"');
    });
});

describe('Google results page', () => {
    const page = parseHtml(`
        <title>tides - Google Search</title>
        <div id="tads">
          <div data-text-ad="1"><a href="https://ads.example/boats"><h3>Buy boats</h3></a><div>Sponsored offer</div></div>
        </div>
        <div id="search"><div id="rso">
          <div class="MjjYud"><div class="g">
            <a href="https://tidesandcurrents.noaa.gov/"><h3>Tides and Currents</h3><cite>noaa.gov</cite></a>
            <div class="VwiC3b">Official NOAA tide predictions, water levels and currents.</div>
          </div></div>
          <div class="MjjYud">
            <div role="heading" aria-level="2"><span>People also ask</span></div>
            <div class="related-question-pair"><a href="https://quiz.example/why"><h3>Why are there two tides a day?</h3></a></div>
          </div>
          <div class="MjjYud"><div class="g">
            <a href="/url?q=https://en.wikipedia.org/wiki/Tide&amp;sa=U"><h3>Tide - Wikipedia</h3></a>
            <div><span>Tides are the rise and fall of sea levels caused by the Moon.</span></div>
          </div></div>
          <div class="MjjYud">
            <h2>Videos</h2>
            <g-scrolling-carousel><a href="https://www.youtube.com/watch?v=1"><h3>Tides explained</h3></a></g-scrolling-carousel>
          </div>
          <div class="MjjYud"><div class="g">
            <a href="https://tidesandcurrents.noaa.gov/#top"><h3>NOAA again</h3></a>
          </div></div>
          <div class="MjjYud"><div class="g">
            <a href="https://maps.google.com/?q=tides"><h3>Tides on Maps</h3></a>
          </div></div>
          <div class="MjjYud"><div class="g">
            <a href="https://www.youtube.com/watch?v=2"><h3>How tides work (video)</h3></a>
            <div class="VwiC3b">A short animation.</div>
          </div></div>
        </div></div>
        <a href="https://policies.google.com/privacy"><h3>Privacy</h3></a>
    `, 'https://www.google.com/search?q=tides');

    test('keeps organic results in order with snippets and sites', () => {
        expect(engine('google').parse(page)).toEqual({
            results: [
                { title: 'Tides and Currents', url: 'https://tidesandcurrents.noaa.gov/', snippet: 'Official NOAA tide predictions, water levels and currents.', site: 'tidesandcurrents.noaa.gov' },
                { title: 'Tide - Wikipedia', url: 'https://en.wikipedia.org/wiki/Tide', snippet: 'Tides are the rise and fall of sea levels caused by the Moon.', site: 'en.wikipedia.org' },
                { title: 'How tides work (video)', url: 'https://www.youtube.com/watch?v=2', snippet: 'A short animation.', site: 'youtube.com' },
            ],
        });
    });

    test('reports the consent page instead of results', () => {
        const consent = parseHtml(`
            <h1>Before you continue to Google</h1>
            <form action="https://consent.google.com/save"><span>Accept all</span></form>
        `, 'https://consent.google.com/ml?continue=https://www.google.com/search?q=tides');
        expect(engine('google').parse(consent)).toEqual({ results: [], blocked: 'consent' });
    });

    test('reports the unusual traffic page instead of results', () => {
        const sorry = parseHtml(`
            <div id="captcha-form">Our systems have detected unusual traffic from your computer network.</div>
        `, 'https://www.google.com/sorry/index?continue=x');
        expect(engine('google').parse(sorry)).toEqual({ results: [], blocked: 'captcha' });
    });
});

describe('DuckDuckGo HTML results page', () => {
    test('unwraps redirect links and skips ads', () => {
        const page = parseHtml(`
            <div id="links">
              <div class="result results_links result--ad">
                <a class="result__a" href="https://duckduckgo.com/y.js?ad_provider=x">Cheap tides</a>
                <a class="result__snippet">Ad copy</a>
              </div>
              <div class="result results_links web-result">
                <h2 class="result__title"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.metoffice.gov.uk%2Ftides&amp;rut=abc">Tide times - Met Office</a></h2>
                <a class="result__url" href="//duckduckgo.com/l/?uddg=x">metoffice.gov.uk/tides</a>
                <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">UK tide times for <b>coastal</b> locations.</a>
              </div>
              <div class="result results_links web-result">
                <h2 class="result__title"><a class="result__a" href="https://example.org/tides">Example tides</a></h2>
                <div class="result__snippet">Plain link without a redirect.</div>
              </div>
            </div>
        `, 'https://html.duckduckgo.com/html/?q=tides');

        expect(engine('duckduckgo').parse(page)).toEqual({
            results: [
                { title: 'Tide times - Met Office', url: 'https://www.metoffice.gov.uk/tides', snippet: 'UK tide times for coastal locations.', site: 'metoffice.gov.uk' },
                { title: 'Example tides', url: 'https://example.org/tides', snippet: 'Plain link without a redirect.', site: 'example.org' },
            ],
        });
    });

    test('reports the bot challenge', () => {
        const page = parseHtml(`
            <div class="anomaly-modal__title">Unfortunately, bots use DuckDuckGo too.</div>
            <form id="challenge-form"><div>Select all squares containing a duck</div></form>
        `, 'https://html.duckduckgo.com/html/?q=tides');
        expect(engine('duckduckgo').parse(page)).toEqual({ results: [], blocked: 'captcha' });
    });

    test('a page without results is just empty', () => {
        const page = parseHtml('<div class="no-results">No results.</div>', 'https://html.duckduckgo.com/html/?q=zzzz');
        expect(engine('duckduckgo').parse(page)).toEqual({ results: [] });
    });
});

describe('Bing results page', () => {
    test('decodes tracking links and skips ads and Bing links', () => {
        const encoded = Buffer.from('https://www.tide-forecast.com/').toString('base64url');
        const page = parseHtml(`
            <ol id="b_results">
              <li class="b_ad"><ul><li><h2><a href="https://ads.example/">Boat ad</a></h2></li></ul></li>
              <li class="b_algo">
                <h2><a href="https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1${encoded}&amp;ntb=1">Tide Forecast</a></h2>
                <div class="b_caption"><p class="b_lineclamp2">Tide times for <strong>12,000</strong> places.</p></div>
              </li>
              <li class="b_algo">
                <h2><a href="https://www.bing.com/videos/search?q=tides">Videos of tides</a></h2>
              </li>
              <li class="b_algo">
                <h2><a href="https://example.net/tides">Example net</a></h2>
                <p>Second snippet.</p>
              </li>
            </ol>
        `, 'https://www.bing.com/search?q=tides');

        expect(engine('bing').parse(page)).toEqual({
            results: [
                { title: 'Tide Forecast', url: 'https://www.tide-forecast.com/', snippet: 'Tide times for 12,000 places.', site: 'tide-forecast.com' },
                { title: 'Example net', url: 'https://example.net/tides', snippet: 'Second snippet.', site: 'example.net' },
            ],
        });
    });

    test('reports the verification challenge', () => {
        const page = parseHtml('<div id="b_captcha">One last step. Please solve the challenge below to continue.</div>', 'https://www.bing.com/search?q=tides');
        expect(engine('bing').parse(page)).toEqual({ results: [], blocked: 'captcha' });
    });
});

describe('edge cases', () => {
    test('a site filter given as a url is reduced to its host', () => {
        const url = new URL(engine('google').request({ query: ' tides ', maxResults: 8, site: 'https://www.noaa.gov/' }).url);
        expect(url.searchParams.get('q')).toBe('tides site:www.noaa.gov');
    });

    test('Bing asks for the last 365 days when the recency is a year', () => {
        const now = Date.UTC(2026, 0, 2);
        const url = new URL(engine('bing').request({ query: 'tides', maxResults: 8, recency: 'year' }, now).url);
        const today = Math.floor(now / 86_400_000);
        expect(url.searchParams.get('filters')).toBe(`ex1:"ez5_${today - 365}_${today}"`);
        expect(url.searchParams.get('count')).toBe('8');
    });

    test('Google falls back to the search container, reads marked snippets and ignores links outside it', () => {
        const page = parseHtml(`
            <div id="search">
              <div class="g"><a href="https://www.google.com/url?url=https://docs.example/a&amp;ved=1"><h3>Docs</h3></a><span data-sncf="1">Marked snippet</span><div>Much longer text that is not the marked snippet at all</div></div>
              <div class="g"><a href="javascript:void(0)"><h3>Script link</h3></a></div>
              <div class="g"><a href="https://empty.example/"><h3></h3></a></div>
            </div>
            <div class="g"><a href="https://outside.example/"><h3>Outside</h3></a></div>
        `, 'https://www.google.com/search?q=docs');

        expect(engine('google').parse(page)).toEqual({
            results: [{ title: 'Docs', url: 'https://docs.example/a', snippet: 'Marked snippet', site: 'docs.example' }],
        });
    });

    test('Google reports unusual traffic shown on the search page itself', () => {
        const page = parseHtml('<div>Our systems have detected unusual traffic from your network.</div>', 'https://www.google.com/search?q=tides');
        expect(engine('google').parse(page)).toEqual({ results: [], blocked: 'captcha' });
    });

    test('a block page that still lists results is treated as results', () => {
        const page = parseHtml(`
            <div id="bnp_container">We use cookies</div>
            <ol id="b_results"><li class="b_algo"><h2><a href="https://r.example/">Result</a></h2></li></ol>
        `, 'https://www.bing.com/search?q=tides');
        expect(engine('bing').parse(page)).toEqual({ results: [{ title: 'Result', url: 'https://r.example/', snippet: '', site: 'r.example' }] });
    });

    test('Bing reports its consent banner when it shows no results', () => {
        const page = parseHtml('<div id="bnp_container">We use cookies</div><ol id="b_results"></ol>', 'https://www.bing.com/search?q=tides');
        expect(engine('bing').parse(page)).toEqual({ results: [], blocked: 'consent' });
    });

    test('Bing keeps tracking links it cannot decode out of the results', () => {
        const page = parseHtml(`
            <ol id="b_results">
              <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=zzplain">Opaque</a></h2></li>
              <li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1%%%">Broken</a></h2></li>
            </ol>
        `, 'https://www.bing.com/search?q=tides');
        expect(engine('bing').parse(page)).toEqual({ results: [] });
    });
});

test('Google keeps a lone result', () => {
    const page = parseHtml('<div id="rso"><div class="g"><a href="https://lone.example/"><h3>Lone</h3></a></div></div>', 'https://www.google.com/search?q=lone');
    expect(engine('google').parse(page)).toEqual({ results: [{ title: 'Lone', url: 'https://lone.example/', snippet: '', site: 'lone.example' }] });
});

test('drops the trailing "Read more" Bing appends to a snippet', () => {
    const results = engine('bing').parse(parseHtml('<ol id="b_results"><li class="b_algo"><h2><a href="https://bun.sh/">Bun</a></h2><p>A fast runtime …Read more</p></li></ol>', 'https://www.bing.com/search?q=bun'));

    expect(results.results[0]!.snippet).toBe('A fast runtime …');
});
