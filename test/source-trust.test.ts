import { expect, test } from 'bun:test';
import { rankBySource, sourceKind } from '../src/tools/source-trust.ts';

test('government, university and intergovernmental sites are official', () => {
    expect(sourceKind('https://www.nasa.gov/missions')).toBe('official');
    expect(sourceKind('https://www.gov.uk/guidance')).toBe('official');
    expect(sourceKind('https://president.gov.by/en')).toBe('official');
    expect(sourceKind('https://www.who.int/news')).toBe('official');
    expect(sourceKind('https://ec.europa.eu/eurostat')).toBe('official');
    expect(sourceKind('https://www.ox.ac.uk/research')).toBe('official');
    expect(sourceKind('https://web.mit.edu/')).toBe('official');
});

test('encyclopedias, journals and record keepers are reference sources', () => {
    expect(sourceKind('https://en.wikipedia.org/wiki/Minsk')).toBe('reference');
    expect(sourceKind('https://www.britannica.com/place/Belarus')).toBe('reference');
    expect(sourceKind('https://www.nature.com/articles/x')).toBe('reference');
    expect(sourceKind('https://doi.org/10.1000/1')).toBe('reference');
    expect(sourceKind('https://www.guinnessworldrecords.com/world-records/largest-needlework')).toBe('reference');
});

test('museums are reference sources only under the .museum domain, an official suffix or a listed museum domain', () => {
    expect(sourceKind('https://www.amnh.museum/')).toBe('reference');
    expect(sourceKind('https://www.britishmuseum.org/collection')).toBe('reference');
    expect(sourceKind('https://museum.si.edu/')).toBe('official');
    expect(sourceKind('https://evilmuseum.com/')).toBe('unrated');
    expect(sourceKind('https://www.museums.by/muzei/nesvizhskiy-zamok/')).toBe('reference');
    expect(sourceKind('https://niasvizh.museum.by/')).toBe('reference');
    expect(sourceKind('https://museumshop.example/')).toBe('unrated');
});

test('repository and scholar labels earn no trust on a domain anyone can register, only listed universities do', () => {
    expect(sourceKind('https://scholar.evil.com/paper')).toBe('unrated');
    expect(sourceKind('https://repo.evil.com/handle/1')).toBe('unrated');
    expect(sourceKind('https://repository.example.net/')).toBe('unrated');
    expect(sourceKind('https://rep.bntu.by/handle/data/114171')).toBe('reference');
    expect(sourceKind('https://elib.bsu.by/handle/1')).toBe('reference');
    expect(sourceKind('https://dspace.mit.edu/handle/1')).toBe('official');
    expect(sourceKind('https://eprints.ox.ac.uk/1')).toBe('official');
});

test('wire services and major newsrooms are news', () => {
    expect(sourceKind('https://www.reuters.com/world/')).toBe('news');
    expect(sourceKind('https://apnews.com/article/x')).toBe('news');
    expect(sourceKind('https://www.bbc.co.uk/news')).toBe('news');
});

test('forums, social networks and blog platforms are user content', () => {
    expect(sourceKind('https://www.reddit.com/r/belarus')).toBe('user content');
    expect(sourceKind('https://www.quora.com/q')).toBe('user content');
    expect(sourceKind('https://medium.com/@someone/post')).toBe('user content');
    expect(sourceKind('https://someone.blogspot.com/2020/01/x.html')).toBe('user content');
    expect(sourceKind('https://ru.pinterest.com/pin/1')).toBe('user content');
    expect(sourceKind('https://dzen.ru/a/xyz')).toBe('user content');
});

test('a look-alike host does not borrow a trusted name', () => {
    expect(sourceKind('https://wikipedia.org.example.com/wiki/x')).toBe('unrated');
    expect(sourceKind('https://notreuters.com/x')).toBe('unrated');
    expect(sourceKind('https://gov.example.com/')).toBe('unrated');
});

test('ranks official and reference sources first and user content last, keeping order within a kind', () => {
    const ranked = rankBySource([
        { url: 'https://www.reddit.com/r/a' },
        { url: 'https://blog.example/one' },
        { url: 'https://en.wikipedia.org/wiki/A' },
        { url: 'https://blog.example/two' },
        { url: 'https://www.nasa.gov/a' },
    ]);
    expect(ranked.map(result => [result.url, result.source])).toEqual([
        ['https://www.nasa.gov/a', 'official'],
        ['https://en.wikipedia.org/wiki/A', 'reference'],
        ['https://blog.example/one', 'unrated'],
        ['https://blog.example/two', 'unrated'],
        ['https://www.reddit.com/r/a', 'user content'],
    ]);
});
