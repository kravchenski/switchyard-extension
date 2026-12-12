import { describe, expect, test } from 'bun:test';
import { isPrivateAddress, readText } from '../src/tools/http.ts';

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
        '100.63.255.255', '100.128.0.1', '[2001:db8::1]', '[::2]', '[::1:1]', '[fbff::1]', '[fec0::1]', '[::ffff:8.8.8.8]', '[2001:db8:1:2:3:4:5:6]',
    ];

    test.each(privateHosts)('%s is private', (host) => {
        expect(isPrivateAddress(`http://${host}/`)).toBe(true);
    });

    test.each(publicHosts)('%s is public', (host) => {
        expect(isPrivateAddress(`http://${host}/`)).toBe(false);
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
