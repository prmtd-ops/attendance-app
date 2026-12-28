import { fetch as undiciFetch, ProxyAgent, Socks5ProxyAgent } from 'undici';

const FORMAT = 'اكتب TELEGRAM_PROXY هيچ: http://host:port أو socks5://user:pass@host:port';

/** fetch for Telegram only, through `proxy` when given. The university site never uses it. */
export function telegramFetch(proxy) {
  if (!proxy) return fetch;
  let url;
  try {
    url = new URL(proxy.includes('://') ? proxy : `http://${proxy}`);
  } catch {
    throw new Error(FORMAT);
  }
  if (!url.hostname) throw new Error(FORMAT);
  let dispatcher;
  if (/^https?:$/.test(url.protocol)) {
    // CONNECT tunnel: the proxy sees only the host name, not the token or the files.
    const auth = url.username
      ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`
      : undefined;
    dispatcher = new ProxyAgent({ uri: url.origin, token: auth, proxyTunnel: true });
  } else if (/^socks5h?:$/.test(url.protocol)) {
    dispatcher = new Socks5ProxyAgent(url.href.replace(/^socks5h/, 'socks5'));
  } else throw new Error(FORMAT);
  return (input, init) => undiciFetch(input, { ...init, dispatcher });
}
