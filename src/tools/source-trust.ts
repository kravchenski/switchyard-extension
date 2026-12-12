export type SourceKind = 'official' | 'reference' | 'news' | 'unrated' | 'user content';

const ORDER: Record<SourceKind, number> = { official: 0, reference: 1, news: 2, unrated: 3, 'user content': 4 };

const OFFICIAL_SUFFIXES = [/\.gov$/, /\.gov\.[a-z]{2}$/, /^gov\.[a-z]{2}$/, /\.mil$/, /\.int$/, /\.edu$/, /\.edu\.[a-z]{2}$/, /\.ac\.[a-z]{2}$/, /\.gouv\.fr$/, /\.gob\.[a-z]{2}$/, /\.gc\.ca$/, /\.europa\.eu$/, /^europa\.eu$/];

const REFERENCE = [
    'wikipedia.org', 'britannica.com', 'scholarpedia.org', 'nature.com', 'science.org', 'sciencedirect.com',
    'springer.com', 'wiley.com', 'tandfonline.com', 'cambridge.org', 'oup.com', 'jstor.org', 'arxiv.org',
    'doi.org', 'pubmed.ncbi.nlm.nih.gov', 'thelancet.com', 'nejm.org', 'bmj.com', 'plos.org', 'cell.com', 'pnas.org',
    'un.org', 'unesco.org', 'worldbank.org', 'imf.org', 'oecd.org', 'guinnessworldrecords.com', 'ourworldindata.org',
    'developer.mozilla.org', 'w3.org', 'ietf.org', 'rfc-editor.org', 'iso.org', 'merriam-webster.com', 'oed.com',
];

const NEWS = [
    'reuters.com', 'apnews.com', 'afp.com', 'bbc.com', 'bbc.co.uk', 'ft.com', 'economist.com', 'bloomberg.com', 'wsj.com',
    'nytimes.com', 'washingtonpost.com', 'theguardian.com', 'npr.org', 'dw.com', 'lemonde.fr', 'spiegel.de',
];

const USER_CONTENT = [
    'reddit.com', 'quora.com', 'answers.com', 'medium.com', 'substack.com', 'blogspot.com', 'wordpress.com', 'livejournal.com',
    'tumblr.com', 'pinterest.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'vk.com', 'ok.ru',
    'youtube.com', 'fandom.com', 'dzen.ru', 'zen.yandex.ru', 'pikabu.ru', 'otvet.mail.ru', 'telegra.ph', 't.me',
    'stackexchange.com', 'stackoverflow.com', 'github.io', 'linkedin.com',
];

function hostOf(url: string) {
    try {
        return new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    } catch {
        return '';
    }
}

const REPOSITORY_LABELS = /^(rep|repository|repo|dspace|elib|libeldoc|eprints|scholar|digital)\./;
function isMuseum(host: string) {
    return host.split('.').slice(0, -1).some(label => /museums?$/.test(label));
}

function belongsTo(host: string, domains: string[]) {
    return domains.some(domain => host === domain || host.endsWith(`.${domain}`));
}

export function sourceKind(url: string): SourceKind {
    const host = hostOf(url);
    if (!host) return 'unrated';
    if (OFFICIAL_SUFFIXES.some(pattern => pattern.test(host))) return 'official';
    if (belongsTo(host, REFERENCE) || REPOSITORY_LABELS.test(host) || isMuseum(host)) return 'reference';
    if (belongsTo(host, NEWS)) return 'news';
    if (belongsTo(host, USER_CONTENT) || /(^|\.)pinterest\.[a-z.]+$/.test(host)) return 'user content';
    return 'unrated';
}

export function rankBySource<T extends { url: string }>(results: T[]): (T & { source: SourceKind })[] {
    return results
        .map((result, index) => ({ result: { ...result, source: sourceKind(result.url) }, index }))
        .sort((a, b) => ORDER[a.result.source] - ORDER[b.result.source] || a.index - b.index)
        .map(entry => entry.result);
}
