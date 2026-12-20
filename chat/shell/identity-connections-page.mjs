// The Settings view reads only the device's link store until someone chooses Connect.
export function buildIdentityConnectionsPage({ h, row, card, btn, api, dialogs }) {
  const status = h('p', { class: 'set-note', role: 'status' });
  const content = h('div');
  const page = h('div', {}, h('h2', { text: 'Connections' }), status, content);
  const labels = new Map(api.providers.map(provider => [provider.id, provider.label]));
  let generation = 0;
  let busy = false;

  async function refresh(message = '') {
    const ticket = ++generation;
    let saved;
    try { saved = await api.read(); } catch { saved = null; }
    if (ticket !== generation) return;
    if (!saved?.ok) {
      content.replaceChildren();
      status.textContent = saved?.code === 'vault-protected'
        ? 'Unlock this app to see saved connections.'
        : 'Saved connections are unavailable right now.';
      return;
    }

    const rows = saved.links.map(link => {
      const label = labels.get(link.issuer) || 'Previously configured identity provider';
      return row(label, 'Linked on this device · ' + link.subject.slice(0, 8),
        btn('Unlink', () => unlink(link, label)));
    });
    if (new Set(saved.links.map(link => link.issuer)).size > 1 && api.correspondence) {
      try {
        const actions = await api.correspondence();
        if (actions) {
          for (const pair of await actions.receipts(saved.links)) {
            rows.push(row('You confirmed both sign-ins are yours', pair +
              '. You asked this app to recognise you across them. No permissions or payments moved.'));
          }
          if (actions.accept) {
            const picker = h('input', { type: 'file', accept: '.json,application/json', hidden: true,
              onchange: () => review(picker.files[0], actions) });
            rows.push(row('Confirm two sign-ins',
              'Choose a statement signed by both providers. This device checks it offline and keeps it in your encrypted vault.',
              [picker, btn('Choose statement', () => picker.click())]));
          }
        }
      } catch { message = 'Sign-in confirmations are unavailable right now.'; }
      if (ticket !== generation) return;
    }
    if (api.begin) for (const provider of api.providers) {
      rows.push(row(provider.label, 'Sign in to link your identity on this device.',
        btn('Connect', () => connect(provider))));
    }
    content.replaceChildren(card(...rows));
    status.textContent = message || (saved.links.length ? '' : 'No saved connections.');
  }

  async function review(file, actions) {
    if (busy || !file) return;
    busy = true;
    const failed = 'Statement not saved. Use a new, valid statement for these connections and check both providers have current keys on this device.';
    try {
      const result = await actions.accept(file);
      await refresh(result === null ? 'Confirmation cancelled.' : result ? 'Confirmation saved.' : failed);
    } catch {
      await refresh(failed);
    } finally {
      busy = false;
    }
  }

  async function unlink(link, label) {
    if (busy) return;
    busy = true;
    try {
      const confirmed = await dialogs.confirm('Remove this connection?',
        'This removes the link to ' + label + ' from this device. Your chats and vault stay as they are.', 'Unlink');
      if (!confirmed) return;
      const removed = await api.remove(link.id);
      await refresh(removed?.ok ? 'Connection removed.' : 'The connection could not be removed.');
    } catch {
      await refresh('The connection could not be removed.');
    } finally {
      busy = false;
    }
  }

  async function connect(provider) {
    if (busy) return;
    busy = true;
    try { await api.begin(provider.id); }
    catch { await refresh('Sign-in could not start. Try again.'); }
    finally { busy = false; }
  }

  page.addEventListener('shell-refresh', () => void refresh());
  return page;
}
