// Two deliberately independent engines. A failure in either must leave the other's call count unchanged.
import { launch, assert } from "./harness.mjs";
import { mocks } from "./picture-fixture.mjs";

const h = await launch({ init: mocks, port: 19488, storage: { "plc.test.image": "1" } });
const { page } = h;
page.setDefaultTimeout(25000);
const openSettings = async section => {
  await page.click('button[aria-label="This device menu"]');
  await page.click('.shell-pop-row:has-text("Settings")');
  await page.click('.settings-nav-item[data-section="' + section + '"]');
};
const closeSettings = () => page.click('button[aria-label="Close settings"]');
const button = name => page.getByRole("button", { name, exact: true }).click();
const plus = async label => {
  await page.click("#shellPlus");
  await page.locator(".shell-pop-row", { hasText: label }).click();
};
const localCalls = () => page.evaluate(() => window.__drawFake.calls.length);
const records = () => page.evaluate(() => window.plcApp.currentThread()?.messages.flatMap(m => m.pictures || []) || []);
const pass = "synthetic image vault test";
const key = "synthetic-service-secret";
const endpoint = "https://image.example.invalid/v1";
const requests = [];
let fail = true;
try {
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    return canvas.toDataURL().split(",")[1];
  });
  await page.route("https://image.example.invalid/**", async route => {
    const request = route.request();
    requests.push({ url: request.url(), body: request.postDataJSON(), authorized: request.headers().authorization === "Bearer " + key });
    await route.fulfill({ status: fail ? 503 : 200, headers: { "access-control-allow-origin": "*" },
      json: fail ? { error: { message: key } } : { data: [{ b64_json: png }] } });
  });

  await openSettings("models");
  await page.click("#imageService summary");
  assert(await page.locator("#imageKey").isHidden(), "no credential entry without encryption");
  await closeSettings();
  await openSettings("security");
  await page.click('.set-row:has-text("App lock") button');
  await page.check("#lockEncrypt");
  await page.fill("#lockNew1", pass);
  await page.fill("#lockNew2", pass);
  await button("Lock the app");
  await button("Remove it");
  await closeSettings();
  await openSettings("models");
  await page.fill("#imageEndpoint", endpoint);
  await page.fill("#imageName", "image-test");
  await button("Save image service");
  const status = page.locator("#imageServiceStatus");
  await status.filter({ hasText: "Enter an API key" }).waitFor();
  await page.fill("#imageEndpoint", endpoint + "/chat/completions");
  await page.fill("#imageKey", key);
  await button("Save image service");
  await status.filter({ hasText: "base address" }).waitFor();
  await page.fill("#imageEndpoint", endpoint);
  await page.fill("#imageKey", key);
  await button("Save image service");
  await status.filter({ hasText: "Saved." }).waitFor();
  assert(!await page.inputValue("#imageKey"), "key cleared from the form");
  await closeSettings();
  await page.reload();
  await page.fill("#unlockPass", pass);
  await page.press("#unlockPass", "Enter");
  await page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell?.registry?.get('plus', 'draw')));

  await plus("Draw a picture");
  await button("Download the model");
  await Promise.all([
    page.waitForRequest("**/ort-wasm-simd-threaded.asyncify.wasm.part-2"),
    button("Download")
  ]);
  await page.waitForFunction(() => [...document.querySelectorAll(".dialog-actions button")].some(b => b.textContent === "Draw" && !b.disabled));
  await page.evaluate(() => { window.__drawFake.fail = true; });
  await page.fill("#drawPrompt", "local only");
  await button("Draw");
  await page.waitForFunction(() => window.__drawFake.calls.length && !document.querySelector(".draw-live"));
  assert(requests.length === 0, "local failure must never send to the service");
  await page.evaluate(() => { window.__drawFake.fail = false; });
  await plus("Draw with a provider");
  const disclosure = await page.locator(".app-dialog").innerText();
  assert(disclosure.includes(endpoint) && /prompt.*512 × 512.*image-test/.test(disclosure), "destination and disclosure before sending");
  await page.fill("#servicePrompt", "outside only");
  assert(requests.length === 0, "no send before consent");
  await button("Send to provider");
  await page.locator(".message.assistant", { hasText: "image service could not draw" }).waitFor();
  assert(await localCalls() === 1, "outside failure must never invoke the local model");
  assert((await records()).length === 0, "no picture after failure");
  assert(!await page.evaluate(key => JSON.stringify(window.plcApp.currentThread()).includes(key), key), "error body never saved");

  fail = false;
  // Make Stop deterministic even when it lands during the encrypted document write.
  await page.evaluate(async () => {
    const { docStore } = await import(window.plcApp.moduleBase() + "chat/documents/doc-store.mjs");
    const put = docStore.put;
    docStore.put = async function (doc) {
      docStore.put = put;
      await put.call(this, doc);
      window.pendingPicture = doc.id;
      await new Promise(resolve => { window.finishPicture = resolve; });
    };
  });
  await plus("Draw with a provider");
  await page.fill("#servicePrompt", "stop during save");
  await button("Send to provider");
  await page.waitForFunction(() => Boolean(window.finishPicture));
  await page.click(".draw-live button");
  await page.evaluate(() => window.finishPicture());
  await page.locator(".message.assistant", { hasText: "Stopped waiting" }).waitFor();
  assert(await page.evaluate(async () => {
    const { docStore } = await import(window.plcApp.moduleBase() + "chat/documents/doc-store.mjs");
    return !(await docStore.get(window.pendingPicture));
  }) && !(await records()).length, "stopping during save leaves neither PNG nor record");

  await plus("Draw with a provider");
  await page.fill("#servicePrompt", "paper boat");
  await button("Send to provider");
  await page.waitForSelector("figure.drawn-picture img[src^='blob:']");
  assert(requests.length === 3 && requests.every(r => r.authorized && r.url === endpoint + "/images/generations" &&
    r.body.size === "512x512" && r.body.model === "image-test") && requests[2].body.prompt === "paper boat", "exact outside requests");
  const [picture] = await records();
  assert(picture.madeOn === new URL(endpoint).origin && picture.model.name === "image-test" && !picture.seed && !JSON.stringify(picture).includes(key), "safe provenance");
  await button("Draw again");
  assert(await page.inputValue("#servicePrompt") === "paper boat" && requests.length === 3, "repeat requires explicit send");
  await button("Cancel");
  await openSettings("models");
  await page.click("#imageService summary");
  await button("Forget image service");
  await status.filter({ hasText: "No image service saved" }).waitFor();
  await closeSettings();
  await button("Draw again");
  assert(requests.length === 3 && await localCalls() === 1 && !await page.locator("#drawPrompt").count(), "forgetting does not reroute repeats");
  assert(!h.errors.length, h.errors.join("\n"));
  console.log("PASS explicit service choice, encrypted reload, refusal, independent failures, picture and repeat");
} finally { await h.close(); }
