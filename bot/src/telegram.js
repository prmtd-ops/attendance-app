import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

// Node gives each address of a host only 250 ms to connect, too little for a slow line to Telegram.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

/** Codes only: the message of a network error can hold the URL, and so the token. */
export function networkReason(e) {
  const inner = [e.cause, ...(e.cause?.errors ?? [])].map((x) => x?.code).filter(Boolean);
  return [e.name, ...new Set(inner)].join(' ');
}

/** Minimal Telegram Bot API client. Error text never includes the token. */
export function createTelegram(token, fetchFn = fetch) {
  async function call(method, params = {}, timeoutMs = 30_000, type = 'application/json') {
    let res;
    try {
      res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': type },
        body: params instanceof ArrayBuffer ? params : JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw Object.assign(new Error(`Telegram ${method}: ${networkReason(e)}`), { unreachable: true });
    }
    const body = await res.json().catch(() => null);
    // Telegram always answers in JSON; anything else is a block page on the way.
    if (!body) throw Object.assign(new Error(`Telegram ${method}: HTTP ${res.status}`), { unreachable: true });
    if (!body.ok) throw new Error(`Telegram ${method}: ${body.description}`);
    return body.result;
  }
  /** A call with files in it. */
  function upload(method, fields) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, ...[value].flat());
    // Encoded here because the proxy's fetch doesn't know Node's own FormData.
    const encoded = new Response(form);
    return encoded.arrayBuffer().then((body) => call(method, body, 60_000, encoded.headers.get('content-type')));
  }
  return {
    call,
    send: (chat_id, text, buttons) =>
      call('sendMessage', { chat_id, text, ...(buttons && { reply_markup: { inline_keyboard: buttons } }) }),
    sendFile: (chatId, buffer, name, caption) =>
      upload('sendDocument', { chat_id: String(chatId), caption, document: [new Blob([buffer]), name] }),
    /** The bot's own picture. Telegram takes a JPEG here. */
    setPhoto: (jpeg) =>
      upload('setMyProfilePhoto', {
        photo: JSON.stringify({ type: 'static', photo: 'attach://file' }),
        file: [new Blob([jpeg], { type: 'image/jpeg' }), 'avatar.jpg'],
      }),
    async download(file_id) {
      const { file_path } = await call('getFile', { file_id });
      const res = await fetchFn(`https://api.telegram.org/file/bot${token}/${file_path}`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Telegram download: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
