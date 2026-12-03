import assert from 'node:assert/strict';

export async function prepareExchangePage(page, apiPort) {
  await page.addInitScript(({ endpoint }) => {
    sessionStorage.setItem('chatConfig', JSON.stringify({ endpoint, token: '', model: 'fake-model', theme: 'light' }));
    sessionStorage.setItem('chatModels', JSON.stringify(['fake-model']));
    localStorage.setItem('plc.inferenceMode.v1', 'api');
    localStorage.setItem('plc.lockSplash.v1', 'off');
  }, { endpoint: 'http://127.0.0.1:' + apiPort + '/v1' });
}

export async function registerExchangeRecipient(page, name, individualId) {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  const result = await page.evaluate(async ({ name, individualId }) => {
    const app = window.plcApp;
    return app.encounters.registerParticipant({
      thread: app.currentThreadId(), kind: 'agent', name, individualId,
    });
  }, { name, individualId });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.participant.id;
}

export async function sendExchangeOrdinaryText(page, text) {
  await page.locator('#messageInput').fill(text);
  await page.locator('#sendBtn').click();
  await page.getByText('Reply to: ' + text, { exact: true }).waitFor();
}

export async function openExchangeDialog(page) {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (!await settings.isVisible()) {
    await page.getByRole('button', { name: 'This device menu' }).click();
    await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
  }
  await settings.locator('[data-section=data]').click();
  await settings.getByRole('button', { name: 'Receive selected reports' }).click();
  const dialog = page.getByRole('dialog', { name: 'Private experience exchange' });
  await dialog.waitFor();
  return dialog;
}

export async function attachExchangeRecipient(dialog, recipient) {
  await dialog.getByLabel('Mail recipient').selectOption(recipient);
  await dialog.getByRole('button', { name: 'Attach selected mailbox' }).click();
  await dialog.getByRole('status').filter({ hasText: 'Mailbox attached for' }).waitFor();
}

export async function previewExchangeReport(dialog, { reportId, revision, sourceSystem, text }) {
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByRole('heading', { name: 'Report preview' }).waitFor();
  await dialog.getByText('Report ' + reportId + ', revision ' + revision + ' from ' + sourceSystem, { exact: true }).waitFor();
  if (text !== undefined) await dialog.getByText(text, { exact: true }).waitFor();
}

export async function acceptExchangeReport(dialog) {
  await dialog.getByRole('button', { name: 'Accept report', exact: true }).click();
  await dialog.getByText('Report accepted for this conversation and recipient.', { exact: true }).waitFor();
}
