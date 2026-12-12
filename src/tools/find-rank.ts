import type { FindCandidate } from '../content/snapshot.ts';

export interface RankedMatch {
    candidate: FindCandidate;
    score: number;
    coverage: number;
}

const STOPWORD_LIST = [
    'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'with', 'and', 'or', 'that', 'this', 'my', 'me', 'please', 'which',
    'is', 'it', 'its', 'by', 'from', 'element', 'called', 'named', 'labeled', 'labelled', 'titled', 'saying', 'says',
    'product', 'dialog', 'popup', 'modal', 'page', 'site', 'website', 'thing', 'one', 'item',
];

const ROLE_WORDS: Record<string, string[]> = {
    button: ['button'], btn: ['button'],
    link: ['link'],
    field: ['textbox', 'searchbox', 'combobox', 'spinbutton'],
    input: ['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio'],
    box: ['textbox', 'searchbox', 'combobox', 'checkbox'],
    textbox: ['textbox', 'searchbox'], textarea: ['textbox'], bar: ['textbox', 'searchbox', 'combobox'],
    checkbox: ['checkbox', 'switch'], radio: ['radio'], toggle: ['switch', 'checkbox'], switch: ['switch', 'checkbox'],
    dropdown: ['combobox', 'listbox', 'button'], select: ['combobox', 'listbox'], combobox: ['combobox'], picker: ['combobox', 'button'],
    tab: ['tab'], slider: ['slider'], option: ['option', 'menuitem', 'radio'],
    image: ['img'], picture: ['img'], photo: ['img'], logo: ['img', 'link'], icon: ['img', 'button'],
    heading: ['heading'], header: ['heading', 'banner'], title: ['heading'],
};

const PHRASES: [RegExp, string][] = [
    [/\b(log ?in|sign ?in|log ?on)\b/g, 'login'],
    [/\b(log ?out|sign ?out|log ?off)\b/g, 'logout'],
    [/\b(sign ?up|create (an )?account|register)\b/g, 'signup'],
    [/\badd to (cart|basket|bag)\b/g, 'cart'],
    [/\b(e-mail|email address)\b/g, 'email'],
    [/\bgot it\b/g, 'accept'],
    [/\blook ?up\b/g, 'search'],
    [/[×✕✖]/g, ' close '],
    [/[☰]/g, ' menu '],
];

const SYNONYM_LIST: string[][] = [
    ['search', 'find', 'query', 'q', 'magnifier', 'magnifying'],
    ['login', 'signin', 'authenticate'],
    ['logout', 'signout'],
    ['signup', 'join', 'enroll'],
    ['submit', 'send', 'continue', 'go', 'ok', 'apply', 'save', 'confirm', 'done', 'post'],
    ['next', 'continue', 'forward', 'proceed'],
    ['previous', 'prev', 'back'],
    ['cart', 'basket', 'bag', 'checkout', 'buy'],
    ['close', 'dismiss', 'cancel', 'exit', 'x', 'hide'],
    ['menu', 'hamburger', 'navigation', 'nav', 'options'],
    ['email', 'mail'],
    ['password', 'passcode', 'pin'],
    ['accept', 'agree', 'allow', 'ok'],
    ['delete', 'remove', 'trash', 'discard'],
    ['edit', 'modify', 'change', 'update'],
    ['settings', 'preferences', 'options', 'config'],
    ['profile', 'account', 'avatar', 'user'],
];

const FIELD_WEIGHTS: [keyof FindCandidate, number][] = [
    ['name', 3], ['aria', 3], ['label', 2.5], ['placeholder', 2.5], ['text', 2], ['type', 2],
    ['title', 1.5], ['attributes', 1.2], ['value', 1], ['nearby', 1], ['href', 0.5],
];

const ROLE_MATCH_BONUS = 2;
const ROLE_MISMATCH_FACTOR = 0.5;
const AMBIGUOUS_RATIO = 0.85;

function stem(token: string) {
    return token.length > 3 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token;
}

const STOPWORDS = new Set(STOPWORD_LIST.map(stem));
const SYNONYMS = SYNONYM_LIST.map(group => group.map(stem));

export function tokens(value: string | undefined) {
    if (!value) return [];
    let text = value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    for (const [pattern, replacement] of PHRASES) text = text.replace(pattern, ` ${replacement} `);
    return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem);
}

function synonymsOf(token: string) {
    return new Set(SYNONYMS.filter(group => group.includes(token)).flat());
}

function fieldScore(token: string, synonyms: Set<string>, field: string[], weight: number) {
    if (field.includes(token)) return weight;
    if (field.some(word => synonyms.has(word))) return weight * 0.8;
    if (token.length >= 3 && field.some(word => word.length >= 4 && (word.startsWith(token) || token.startsWith(word)))) return weight * 0.6;
    return 0;
}

interface Query {
    words: string[];
    roles: Set<string>;
    phrase: string;
}

export function parseQuery(query: string): Query {
    const all = tokens(query);
    const roles = new Set(all.flatMap(word => ROLE_WORDS[word] ?? []));
    const words = all.filter(word => !STOPWORDS.has(word) && !ROLE_WORDS[word]);
    return { words, roles, phrase: words.join(' ') };
}

function score(query: Query, candidate: FindCandidate): RankedMatch | undefined {
    const roleMatches = query.roles.has(candidate.role);
    if (!query.words.length) return roleMatches ? { candidate, score: 1, coverage: 1 } : undefined;
    const fields = FIELD_WEIGHTS.map(([key, weight]) => [tokens(candidate[key] as string | undefined), weight] as const);
    let total = 0;
    let matched = 0;
    for (const word of query.words) {
        const synonyms = synonymsOf(word);
        const best = Math.max(0, ...fields.map(([field, weight]) => fieldScore(word, synonyms, field, weight)));
        total += best;
        if (best > 0) matched++;
    }
    const coverage = matched / query.words.length;
    if (!matched || coverage < 0.5) return undefined;
    const name = tokens(candidate.name || candidate.aria || candidate.placeholder).join(' ');
    if (name === query.phrase) total += 3;
    else if (name.includes(query.phrase)) total += 2;
    let value = total * (0.5 + coverage);
    if (query.roles.size) value = roleMatches ? value + ROLE_MATCH_BONUS * (0.5 + coverage) : value * ROLE_MISMATCH_FACTOR;
    if (candidate.interactive) value += 0.3;
    if (candidate.inViewport) value += 0.1;
    return { candidate, score: value, coverage };
}

/** Scores page elements against a plain-language description; ties keep page order. */
export function rankCandidates(query: string, candidates: FindCandidate[]) {
    const parsed = parseQuery(query);
    const matches = candidates
        .map(candidate => score(parsed, candidate))
        .filter((match): match is RankedMatch => match !== undefined)
        .sort((a, b) => b.score - a.score);
    const [first, second] = matches;
    const ambiguous = !!first && !!second && second.coverage === first.coverage && second.score >= first.score * AMBIGUOUS_RATIO;
    return { matches, ambiguous };
}

/** Puts the refs a model picked first, keeping only refs that were offered, then the rest in lexical order. */
export function applyModelOrder(matches: RankedMatch[], refs: string[]) {
    const byRef = new Map(matches.map(match => [match.candidate.ref, match]));
    const picked = [...new Set(refs)].flatMap(ref => byRef.get(ref) ?? []);
    return [...picked, ...matches.filter(match => !picked.includes(match))];
}
