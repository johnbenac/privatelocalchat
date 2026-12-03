import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const permitTool = fileURLToPath(new URL('./t33-witness-permit.py', import.meta.url));
const pathFor = name => '/v1/managed-guests/' + name;
const hash = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);

export function witnessPermit(directory, deadline, driver = randomUUID()) {
  function call(action, original) {
    const args = [permitTool, directory, String(deadline), action, driver];
    if (original !== undefined) args.push(original);
    return JSON.parse(execFileSync('/usr/bin/python3', args, { encoding: 'utf8', timeout: 2000 }));
  }
  return { read: () => call('read'), reserve: () => call('reserve'), dispatch: id => call('dispatch', id) };
}

export async function installWitness(context, { bridgeOrigin, scope, permit, deadline, report }) {
  // Installed before navigation, including in any replacement driver. Block
  // service workers at context creation so no work request bypasses routing.
  let original;
  await context.route(url => url.pathname === pathFor('work') || url.pathname === pathFor('subscribe'), async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== bridgeOrigin || url.search || Date.now() >= deadline) return route.abort();
    if (request.method() === 'OPTIONS') return route.continue();
    if (request.method() !== 'POST') return route.abort();

    let fields;
    try { fields = request.postDataJSON(); } catch { return route.abort(); }
    if (!validId(fields?.id) || !Object.entries(scope).every(([key, value]) => fields[key] === value)) {
      report({ stage: 'scope-refused' });
      return route.abort();
    }
    if (url.pathname === pathFor('subscribe')) {
      if (fields.id !== original) return route.abort();
      report({ stage: 'same-original-reopen', original });
      return route.continue();
    }

    let claim;
    try { claim = permit.dispatch(fields.id); } catch {
      report({ stage: 'permit-unavailable' });
      return route.abort();
    }
    if (!claim.allowed) {
      report({ stage: 'duplicate-replacement-refused', original: claim.original });
      return route.abort();
    }
    original = fields.id;
    report({ stage: 'dispatch-recorded', original, originalHash: hash(original) });
    if (Date.now() >= deadline) {
      report({ stage: 'dispatch-expired', original });
      return route.abort();
    }
    // A crash on either side of continue leaves the permit spent. The journal
    // deliberately makes no claim about upstream acceptance at this point.
    return route.continue();
  });
  context.on('response', response => {
    if (response.url() !== bridgeOrigin + pathFor('work')
        || response.request().method() !== 'POST' || response.ok()) return;
    report({ stage: 'work-http-refused', status: response.status(), original });
  });
  return () => original;
}

// Observe a separate bounded clone in the browser. The UI can cancel its own
// branch after a terminal frame without invalidating the verification capture.
export async function observeReopens(context, { bridgeOrigin, encounter, original, report }) {
  const observations = [];
  await context.exposeBinding('plcWitnessObservation', (_source, id, observation) => {
    if (!id || id !== original()) return;
    observations.push(observation);
    report({ ...observation, original: id });
  });
  await context.addInitScript(({ url, encounter }) => {
    const fetchRequest = window.fetch.bind(window);
    const watch = async (id, response) => {
      if (!response.ok) {
        await window.plcWitnessObservation(id, { stage: 'reopen-refused', status: response.status });
        return;
      }
      if (response.headers.get('Content-Type')?.split(';')[0] !== 'application/x-ndjson') {
        await window.plcWitnessObservation(id, { stage: 'reopen-capture-failed' });
        return;
      }
      const reader = response.clone().body.getReader();
      const timer = setTimeout(() => { void reader.cancel().catch(() => {}); }, 11000);
      const decoder = new TextDecoder();
      let bytes = 0;
      let buffer = '';
      const digest = async value => {
        const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
        return Array.from(new Uint8Array(data), byte => byte.toString(16).padStart(2, '0')).join('');
      };
      try {
        while (bytes < 65536) {
          const { value, done } = await reader.read();
          if (done) return;
          bytes += value.byteLength;
          if (bytes > 65536) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const frame = JSON.parse(line);
            if (frame.ok === false) {
              await window.plcWitnessObservation(id, { stage: 'reopen-scope-refused' });
              continue;
            }
            const progress = frame.progress;
            if (typeof progress?.id !== 'string') continue;
            const states = ['accepted', 'delivered', 'exposed'].filter(state => progress.states?.includes(state));
            if (states.length) {
              await window.plcWitnessObservation(id, { stage: 'reopen-receipts', states,
                nativeOriginalHash: await digest(progress.id) });
            }
            for (const reply of progress.replies ?? []) {
              if (reply?.kind !== 'reply' || reply.encounter !== encounter
                  || reply.audience?.kind !== 'encounter' || reply.expression !== 'said'
                  || reply.causes?.length !== 1 || reply.causes[0] !== progress.id
                  || typeof reply.id !== 'string' || typeof reply.delivered !== 'string') continue;
              const label = reply.status === 'interrupted' ? 'Resident (interrupted): ' : 'Resident: ';
              await window.plcWitnessObservation(id, { stage: 'public-reply-frame',
                occurrenceHash: await digest(reply.id), nativeOriginalHash: await digest(progress.id),
                speakerHash: await digest(JSON.stringify(reply.speaker ?? null)),
                uiHash: await digest(label + reply.delivered) });
            }
          }
        }
        await window.plcWitnessObservation(id, { stage: 'reopen-capture-failed' });
      } catch {
        await window.plcWitnessObservation(id, { stage: 'reopen-capture-failed' });
      } finally {
        clearTimeout(timer);
        void reader.cancel().catch(() => {});
      }
    };
    window.fetch = async (input, init) => {
      const response = await fetchRequest(input, init);
      if (input === url && init?.method === 'POST') {
        const id = JSON.parse(init.body).id;
        void watch(id, response).catch(() => window.plcWitnessObservation(id, {
          stage: 'reopen-capture-failed',
        }));
      }
      return response;
    };
  }, { url: bridgeOrigin + pathFor('subscribe'), encounter });
  return observations;
}

export async function runWitness(context, { receiverOrigin, bearer, bridgeOrigin, scope,
  deadline, permit, report, invitation, pollMs = 4000 }) {
  const original = await installWitness(context, { bridgeOrigin, scope, permit, deadline, report });
  const observations = await observeReopens(context, { bridgeOrigin, encounter: scope.encounter,
    original, report });
  const page = context.pages()[0];
  const status = page.getByRole('status');
  let stage = 'startup';
  try {
    await page.goto(receiverOrigin + '/resident#invite=' + bearer);
    await status.getByText('Joined as a guest.', { exact: true }).waitFor();
    stage = 'submission';
    await page.getByRole('textbox', { name: 'Message' }).fill(invitation);
    // A failed driver can detach interception while Chromium still has a
    // request queued. Spend the one window permit before allowing that click.
    const reservation = permit.reserve();
    if (!reservation.allowed) return { result: 'duplicate-replacement-refused', original: reservation.original };
    report({ stage: 'submission-reserved' });
    if (Date.now() >= deadline) return { result: 'reserved-at-cutoff' };
    await page.getByRole('button', { name: 'Send', exact: true }).click({
      timeout: Math.max(1, Math.min(5000, deadline - Date.now())),
    });
    const check = page.getByRole('button', { name: 'Check delivery' });
    const replies = page.getByRole('list', { name: 'Room replies' }).getByRole('listitem');
    await check.waitFor();
    stage = 'reopen';
    let seen;
    while (Date.now() < deadline - 1000) {
      const before = observations.length;
      try {
        await check.click({ timeout: Math.min(11000, deadline - Date.now()) });
        // The UI enables Check delivery only after it has handled the stream.
        // The observer can be briefly behind it, so wait for its local receipt.
        const waitUntil = Math.min(Date.now() + 11000, deadline);
        while (observations.length === before && Date.now() < waitUntil) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        const frames = observations.slice(before);
        if (frames.some(frame => ['reopen-refused', 'reopen-scope-refused'].includes(frame.stage))) {
          return { result: 'refused', original: original() };
        }
        const frame = frames.find(item => item.stage === 'public-reply-frame');
        if (frame && await replies.count() === 1 && hash(await replies.first().textContent()) === frame.uiHash) {
          if (seen === frame.occurrenceHash) return { result: 'public-reply-replayed-once', original: original(), ...frame };
          seen = frame.occurrenceHash;
        }
      } catch {
        report({ stage: 'reopen-capture-failed' });
      }
      if (!original()) return { result: 'no-dispatch-recorded' };
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(pollMs, deadline - Date.now()))));
    }
    return { result: 'no-verified-public-replay', original: original() };
  } catch {
    return { result: stage + '-failed', original: original() };
  }
}
