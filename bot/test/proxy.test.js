import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { telegramFetch } from '../src/proxy.js';
import { createTelegram } from '../src/telegram.js';

const listen = (server, t) =>
  new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port))).then((port) => {
    t.after(() => (server.closeAllConnections?.(), server.close()));
    return port;
  });

// Stands in for api.telegram.org: only reachable through the proxies below.
const target = (t) =>
  listen(http.createServer((req, res) => res.end(JSON.stringify({ ok: true, result: { via: req.url } }))), t);

const viaHost = (f) => createTelegram('T', (url, init) => f(url.replace('https://api.telegram.org', 'http://telegram.invalid'), init));

test('goes through an HTTP proxy with a password', async (t) => {
  const to = await target(t);
  const seen = [];
  const proxy = http.createServer().on('connect', (req, socket) => {
    seen.push([req.url, req.headers['proxy-authorization']]);
    const up = net.connect(to, '127.0.0.1', () => socket.write('HTTP/1.1 200 OK\r\n\r\n'));
    up.pipe(socket).pipe(up);
    socket.on('error', () => {});
    t.after(() => (socket.destroy(), up.destroy()));
  });
  const port = await listen(proxy, t);
  const tg = viaHost(telegramFetch(`http://me:p%40ss@127.0.0.1:${port}`));
  assert.deepEqual(await tg.call('getMe'), { via: '/botT/getMe' });
  assert.deepEqual(seen, [['telegram.invalid:80', `Basic ${Buffer.from('me:p@ss').toString('base64')}`]]);
});

for (const scheme of ['socks5', 'socks5h']) {
  test(`goes through a ${scheme} proxy, which also resolves the name`, async (t) => {
    const to = await target(t);
    const hosts = [];
    const proxy = net.createServer((c) => {
      c.on('error', () => {});
      c.once('data', () => {
        c.write(Buffer.from([5, 0]));
        c.once('data', (d) => {
          if (d[3] === 3) hosts.push(d.subarray(5, 5 + d[4]).toString());
          const up = net.connect(to, '127.0.0.1', () => {
            c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
            up.pipe(c).pipe(up);
          });
          t.after(() => (c.destroy(), up.destroy()));
        });
      });
    });
    const port = await listen(proxy, t);
    const tg = viaHost(telegramFetch(`${scheme}://127.0.0.1:${port}`));
    assert.deepEqual(await tg.call('getMe'), { via: '/botT/getMe' });
    assert.deepEqual(hosts, ['telegram.invalid']);
  });
}

test('no proxy means plain fetch, and a bad address is explained', () => {
  assert.equal(telegramFetch(''), fetch);
  assert.throws(() => telegramFetch('tg://proxy?server=x'), /TELEGRAM_PROXY/);
  assert.throws(() => telegramFetch('http://'), /TELEGRAM_PROXY/);
});
