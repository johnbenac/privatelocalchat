// Offers from a chosen peer (T1643). The operator's host receives them; the
// page only reads what the same-origin bridge verified. Choosing one opens the
// same review as a chosen file: nothing is saved until the person reviews and
// presses Save, and a peer's name or say-so is never an identity or authority.
const BASE = '/plc-experience/v1/peer/';
const LIMIT = 8 * 1024 * 1024;

async function post(fetchImpl, action, body, signal) {
  const response = await fetchImpl(BASE + action, { method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const type = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || (action === 'list' ? type !== 'application/json' : type !== 'application/octet-stream')) {
    throw Object.assign(new Error('peer-intake-unavailable'), { code: 'peer-intake-unavailable' });
  }
  if (action === 'list') return response.json();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > LIMIT) throw Object.assign(new Error('too-large'), { code: 'too-large' });
  return bytes;
}

const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');

/** review(text) opens the ordinary character review; tell(title, message) says something plainly. */
export function createPeerOffers({ el, openAppDialog, review, tell, crypto = globalThis.crypto, fetchImpl = globalThis.fetch }) {
  let open = null;
  return function openPeerOffers() {
    if (open && !open.closed) return open;
    const content = el('div');
    const status = el('p', 'hint-text'); status.setAttribute('role', 'status');
    const list = el('ul');
    content.append(el('p', null, 'Packages a peer you chose delivered to this device. Nothing here is added until you review it and press Save. A peer’s name is shown from your own list and proves nothing about who they are.'), status, list);
    const dialog = openAppDialog({ title: 'Offers from a chosen peer', content, actions: [{ label: 'Close', primary: true }] });
    open = dialog;
    const say = text => { status.textContent = text; };
    async function choose(offer) {
      try {
        const bytes = await post(fetchImpl, 'read', { sha256: offer.sha256 });
        if (bytes.byteLength !== offer.bytes || hex(await crypto.subtle.digest('SHA-256', bytes)) !== offer.sha256) {
          say('This offer did not match its recorded fingerprint. Nothing was added.');
          return;
        }
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { say('This offer is not a character package. Nothing was added.'); return; }
        dialog.close();
        await review(text);
      } catch { say('This offer is no longer available. Nothing was added.'); }
    }
    (async () => {
      try {
        const { offers } = await post(fetchImpl, 'list', {});
        if (!Array.isArray(offers) || !offers.length) { say('No peer has delivered a package. Ask the operator to receive one first.'); return; }
        for (const offer of offers) {
          const item = el('li');
          const who = offer.peer?.name ? 'from ' + offer.peer.name : 'from a peer you selected';
          item.append(el('span', null, offer.name + ' (' + Math.ceil(offer.bytes / 1024) + ' KB) ' + who + ' via ' + (offer.routes?.[0] ?? 'a direct route') + ' '));
          const button = el('button', 'secondary', 'Review');
          button.type = 'button';
          button.addEventListener('click', () => choose(offer));
          item.append(button);
          list.append(item);
        }
        say('Choose one to review.');
      } catch { say('No peer intake is set up on this device.'); }
    })();
    return dialog;
  };
}
