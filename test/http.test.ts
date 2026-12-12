import { describe, expect, test } from 'bun:test';
import { checksAddressSpace, isIpAddress, isPrivateAddress, isPrivateIp, readText, type PublicRequestInit } from '../src/tools/http.ts';

describe('private addresses', () => {
    const privateHosts = [
        'localhost', 'app.localhost', 'localhost.', '0.0.0.0', '0.1.2.3', '10.0.0.1', '127.0.0.1', '127.255.255.254',
        '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.64.0.1', '100.127.255.255',
        '[::1]', '[::]', '[fc00::1]', '[fdff::1]', '[fe80::1]', '[febf::1]', '[::ffff:10.0.0.1]', '[::ffff:100.64.0.1]',
        'nas', 'mylocalhost', 'router.', 'printer.local', 'nas.lan', 'box.home', 'hub.home.arpa', 'db.internal', 'wiki.intranet', 'mail.corp',
        'vault.private', 'host.localdomain', 'site.test', 'nothing.invalid', 'hidden.onion', 'NAS.LAN.',
        'nip.io', '10.0.0.1.nip.io', '10-0-0-1.nip.io', 'app.192.168.1.1.sslip.io', 'xip.io', '127.0.0.1.xip.io', 'localtest.me', 'a.localtest.me',
        'lvh.me', 'api.lvh.me', 'vcap.me', 'x.vcap.me', 'traefik.me', 'app.traefik.me', 'localhost.direct', 'x.localhost.direct',
    ];
    const publicHosts = [
        'example.com', 'localhost.example', 'mylocalhost.com', 'lan.example.com', 'local.com', 'internal.example', 'notnip.io', 'nip.io.example', 'testing.dev', 'shop.example', '1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1', '126.0.0.1', '128.0.0.1',
        '169.253.0.1', '1.254.0.1', '172.15.255.255', '172.32.0.1', '8.168.0.1', '192.167.0.1', '192.169.0.1', '1.16.0.1', '1.64.0.1',
        '100.63.255.255', '100.128.0.1', '[2606:4700::1111]', '[2a00:1450::1]', '[3fff:ffff::1]', '[::ffff:8.8.8.8]', '[2001:4860:4860::8888]',
    ];

    test.each(privateHosts)('%s is private', (host) => {
        expect(isPrivateAddress(`http://${host}/`)).toBe(true);
    });

    test.each(publicHosts)('%s is public', (host) => {
        expect(isPrivateAddress(`http://${host}/`)).toBe(false);
    });
});

describe('only global unicast addresses are public', () => {
    const special = [
        ['198.18.0.0/15 benchmarking', '198.18.0.1'], ['198.18.0.0/15 benchmarking', '198.19.255.255'],
        ['192.0.0.0/24 protocol assignments', '192.0.0.8'], ['192.0.2.0/24 documentation', '192.0.2.1'],
        ['198.51.100.0/24 documentation', '198.51.100.7'], ['203.0.113.0/24 documentation', '203.0.113.200'],
        ['224.0.0.0/4 multicast', '224.0.0.1'], ['224.0.0.0/4 multicast', '239.255.255.250'],
        ['240.0.0.0/4 reserved', '240.0.0.1'], ['255.255.255.255 broadcast', '255.255.255.255'],
        ['fec0::/10 site-local', 'fec0::1'], ['fec0::/10 site-local', 'feff::1'],
        ['::/96 IPv4-compatible', '::8.8.8.8'], ['::/96 IPv4-compatible', '::a00:1'],
        ['ff00::/8 multicast', 'ff02::1'], ['ff00::/8 multicast', 'ff0e::fb'],
        ['2001:db8::/32 documentation', '2001:db8::1'], ['2001:db8::/32 documentation', '2001:db8:1:2:3:4:5:6'],
        ['64:ff9b::/96 NAT64 of a private address', '64:ff9b::10.0.0.1'], ['64:ff9b::/96 NAT64 of a private address', '64:ff9b::7f00:1'],
        ['64:ff9b:1::/48 NAT64 of a private address', '64:ff9b:1::192.168.0.1'], ['64:ff9b:1::/48 NAT64 of a private address', '64:ff9b:1:a00:1::'], ['64:ff9b:1::/48 NAT64 of a private address', '64:ff9b:1:808:8:800:a00:1'],
        ['2002::/16 6to4 of a private address', '2002:a00:1::1'], ['2002::/16 6to4 of a private address', '2002:7f00:1::'],
        ['::ffff:0:0/96 mapped private address', '::ffff:198.18.0.1'], ['::ffff:0:0/96 mapped private address', '::ffff:224.0.0.1'],
        ['outside 2000::/3', '1000::1'], ['outside 2000::/3', '4000::1'],
    ];
    const global = [
        ['198.17.255.255 below benchmarking', '198.17.255.255'], ['198.20.0.1 above benchmarking', '198.20.0.1'],
        ['192.0.1.1 between protocol and documentation', '192.0.1.1'], ['198.51.99.1 near documentation', '198.51.99.1'],
        ['203.0.112.1 near documentation', '203.0.112.1'], ['223.255.255.255 below multicast', '223.255.255.255'],
        ['64:ff9b::/96 NAT64 of a public address', '64:ff9b::8.8.8.8'], ['2002::/16 6to4 of a public address', '2002:808:808::1'],
        ['::ffff:0:0/96 mapped public address', '::ffff:1.1.1.1'], ['global unicast', '2001:4860:4860::8888'], ['global unicast', '2a03:2880::1'],
    ];

    test.each(special)('%s: %s is refused', (_range, address) => {
        expect(isPrivateIp(address)).toBe(true);
        expect(isPrivateAddress(`http://${address.includes(':') ? `[${address}]` : address}/`)).toBe(true);
    });

    test.each(global)('%s: %s is public', (_range, address) => {
        expect(isPrivateIp(address)).toBe(false);
    });
});

describe('resolved addresses', () => {
    const privateIps = ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:7f00:1', '[::1]'];
    const publicIps = ['93.184.215.14', '8.8.8.8', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:808:808'];

    test.each(privateIps)('%s is private', (address) => {
        expect(isPrivateIp(address)).toBe(true);
    });

    test.each(publicIps)('%s is public', (address) => {
        expect(isPrivateIp(address)).toBe(false);
    });

    test('tells addresses from names', () => {
        expect(['93.184.215.14', '::1', '2606:4700::1111', '[::1]', '::ffff:10.0.0.1'].map(isIpAddress)).toEqual([true, true, true, true, true]);
        expect(['example.com', 'edge.example.net.', '1.2.3', '1.2.3.4.5', 'cafe', 'g::1', '1:2:3:4:5:6:7:8:9', ''].map(isIpAddress)).toEqual(Array(8).fill(false));
    });
});

describe('reading a body', () => {
    test('stops at the byte limit even when the server never ends the body and cancels the rest', async () => {
        let cancelled = false;
        const endless = new ReadableStream<Uint8Array>({
            pull: (controller) => controller.enqueue(new TextEncoder().encode('abcdefgh')),
            cancel: () => { cancelled = true; },
        });

        const text = await readText(new Response(endless, { headers: { 'content-type': 'text/plain' } }), 20);

        expect(text).toBe('abcdefghabcdefghabcd');
        await Bun.sleep(0);
        expect(cancelled).toBe(true);
    });

    test('decodes with the charset of the header, then of the page, then as UTF-8', async () => {
        const latin = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
        const meta = new Uint8Array([...new TextEncoder().encode('<meta charset="iso-8859-1"><p>caf'), 0xe9]);

        expect(await readText(new Response(latin, { headers: { 'content-type': 'text/plain; charset=ISO-8859-1' } }))).toBe('café');
        expect(await readText(new Response(meta, { headers: { 'content-type': 'text/html' } }))).toBe('<meta charset="iso-8859-1"><p>café');
        expect(await readText(new Response('café', { headers: { 'content-type': 'text/plain; charset=unknown-thing' } }))).toBe('café');
        expect(await readText(new Response('café'))).toBe('café');
    });
});

describe('telling whether the browser checks address spaces', () => {
    test('is true only when a request keeps the public address space it was given', () => {
        class Checking {
            targetAddressSpace?: string;
            constructor(_url: string, init: PublicRequestInit) {
                this.targetAddressSpace = init.targetAddressSpace;
            }
        }
        class Refusing {
            constructor() {
                throw new TypeError('unknown option');
            }
        }

        expect(checksAddressSpace(Checking)).toBe(true);
        expect(checksAddressSpace(Request)).toBe(false);
        expect(checksAddressSpace(Refusing)).toBe(false);
    });
});
