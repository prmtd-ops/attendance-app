/** Minimal Telegram Bot API client. Error text never includes the token. */
export function createTelegram(token, fetchFn = fetch) {
  async function call(method, params = {}, timeoutMs = 30_000) {
    let res;
    try {
      res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error(`Telegram ${method}: ${e.name}`);
    }
    const body = await res.json();
    if (!body.ok) throw new Error(`Telegram ${method}: ${body.description}`);
    return body.result;
  }
  return {
    call,
    send: (chat_id, text, buttons) =>
      call('sendMessage', { chat_id, text, ...(buttons && { reply_markup: { inline_keyboard: buttons } }) }),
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
