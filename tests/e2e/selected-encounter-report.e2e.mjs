import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';
import { readSelectedReport } from '../../chat/encounters/selected-report-wire.mjs';

const real = Boolean(process.env.PLC_REPORT_SAMPLE);
const profileDir = real ? newProfileDir('selected-report') : null;
const app = await launch({ port: 18572, profileDir });
const { page } = app;
const prompt = 'In one sentence, describe a paper boat floating on a puddle.';
const events = () => page.evaluate(() => {
  const app = window.plcApp;
  return app.encounters.events({ thread: app.currentThreadId() });
});

try {
  if (real) {
    await page.waitForFunction(() => window.__plcBooted && window.localModels?.state?.device);
    const load = page.evaluate(async () => {
      window.localModels.setMode('local');
      await window.localModels.switchTier('nano');
      await window.localModels.ensureReady();
    });
    const notice = page.getByRole('dialog').filter({ hasText: 'Where the models come from' });
    const consent = notice.getByRole('button', { name: 'Download', exact: true }).click({ timeout: 30000 });
    await Promise.race([load, consent.catch(() => load)]);
    await load;
    const kind = await page.evaluate(() => window.localModels.state.load.info?.capabilities?.kind);
    assert(kind === 'local-cpu', 'the selected browser runtime is a real local CPU engine, got ' + kind);
    await app.context.route('**/*', route => new URL(route.request().url()).origin === app.origin
      ? route.continue() : route.abort('internetdisconnected'));
  }
  await page.locator('#messageInput').fill(prompt);
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => {
    const app = window.plcApp;
    return app.encounters.events({ thread: app.currentThreadId() })
      .some(event => event.expression === 'model' && event.state === 'final' && event.outcome === 'complete');
  }, null, { timeout: 180000 });
  const initial = await events();
  const person = initial.find(event => event.expression === 'person' && event.content?.text === prompt);
  const model = initial.find(event => event.expression === 'model' && event.content?.text);
  assert(person && model, 'a real browser conversation records distinct speakers');

  await page.getByRole('button', { name: 'This device menu' }).click();
  await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
  await page.getByRole('dialog', { name: 'Settings' }).locator('[data-section=data]').click();
  await page.getByRole('button', { name: 'Transfer chats and backups', exact: true }).click();
  const card = page.getByRole('region', { name: 'Export selected encounter report' });
  const prepare = card.getByRole('button', { name: 'Prepare report' });
  assert(await prepare.isDisabled(), 'the audience has no implicit default');
  await card.getByRole('checkbox', { name: new RegExp('^You \\(human\\)') }).check();
  await prepare.click();
  const save = card.getByRole('button', { name: 'Save report file' });
  await save.waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), save.click()]);
  const bytes = await readFile(await download.path());
  const read = await readSelectedReport(bytes, { recipient: person.speaker });
  assert(read.ok, 'the shared T1842 receiver accepts the produced file');
  assert(read.report.audience.length === 1 && read.report.audience[0] === person.speaker, 'only the explicit recipient');
  for (const source of [person, model]) {
    const event = read.report.events.find(item => item.id === source.id);
    assert(event?.occ.id === source.occ.id && event.occ.digest === source.occ.digest
      && event.speaker === source.speaker && event.content.text === source.content.text
      && event.outcome === source.outcome, 'reported event preserves the exact browser source occurrence');
  }
  assert(!(await readSelectedReport(bytes, { recipient: model.speaker })).ok, 'an unselected recipient is refused');
  assert(JSON.stringify(await events()) === JSON.stringify(initial), 'report export leaves the source ledger unchanged');
  if (real) {
    await writeFile(process.env.PLC_REPORT_SAMPLE, bytes, { flag: 'wx', mode: 0o600 });
    console.log('Public-safe attributed report SHA-256 ' + createHash('sha256').update(bytes).digest('hex'));
  }
  console.log('PASS explicit audience, actual browser export, exact attribution, refusal and source isolation');
} finally {
  await app.close();
  if (profileDir) await rm(profileDir, { recursive: true, force: true });
}
