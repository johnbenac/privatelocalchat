// SPDX-License-Identifier: AGPL-3.0-only
// Private Planner threads/1. Only the operator process holds a session or cursor.
const names = new Map([
  ['t963-john', 'John'],
  ['t963-resident-a', 'Theo'],
  ['t963-resident-b', 'Lucia'],
]);

export function availability(proof, alive, now = Date.now()) {
  const age = now - Date.parse(proof?.at);
  const fresh = age >= 0 && age < 10000 && Number.isSafeInteger(proof.pid) && proof.pid > 0 && alive(proof.pid);
  return [...names.keys()].slice(1).map((id) => !!fresh && proof.hosts?.[id] === 'running');
}

export function threadReader({ base, thread, session, fetchPage = fetch }) {
  if (!/^th_[0-9a-f]{32}$/.test(thread)) throw Error('Invalid private thread');
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.username || url.password || url.href !== url.origin + '/')
    throw Error('Expected an HTTPS origin');
  url.pathname = '/api/threads/' + thread + '/messages';
  let cursor,
    busy = false;
  return async function read(reconnect = false) {
    if (busy) return { state: 'unavailable' };
    busy = true;
    try {
      let since = reconnect ? null : cursor;
      const rows = [];
      for (let n = 0; n < 20; n++) {
        const key = session();
        if (!key) return { state: 'refused' };
        const page = new URL(url);
        if (since) page.searchParams.set('since', since);
        const res = await fetchPage(page, {
          method: 'GET',
          headers: { 'X-Cosmo-Session': key },
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return { state: [401, 403].includes(res.status) ? 'refused' : 'unavailable' };
        const data = await res.json();
        if (
          !Array.isArray(data.messages) ||
          typeof data.more !== 'boolean' ||
          !data.cursor ||
          typeof data.cursor !== 'string'
        )
          throw Error();
        for (const m of data.messages) {
          if (
            m.thread_id !== thread ||
            !names.has(m.speaker) ||
            !Number.isSafeInteger(m.id) ||
            m.id < 1 ||
            typeof m.text !== 'string' ||
            !Number.isFinite(Date.parse(m.at)) ||
            (m.reply_to != null && (!Number.isSafeInteger(m.reply_to) || m.reply_to >= m.id || m.reply_to < 1))
          )
            throw Error();
          rows.push({
            id: m.id,
            speaker: names.get(m.speaker),
            text: m.text,
            at: Date.parse(m.at),
            parent: m.reply_to ?? null,
          });
        }
        if (data.more && (!data.messages.length || since === data.cursor)) throw Error();
        since = data.cursor;
        if (!data.more) {
          cursor = since;
          return { state: 'ok', thread, rows };
        }
      }
    } catch {
      /* never relay the server response, session or diagnostic text */
    } finally {
      busy = false;
    }
    return { state: 'unavailable' };
  };
}
