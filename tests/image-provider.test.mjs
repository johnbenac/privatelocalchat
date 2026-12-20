import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createImageProvider } from "../chat/provider/image-provider.mjs";

const cfg = { endpoint: "https://example.invalid/custom/v1", model: "test-image", key: "fixture-token" };
const input = { endpoint: cfg.endpoint, model: cfg.model, prompt: "An island" };
const png = Buffer.from("89504e470d0a1a0a0000000d494844520000020000000200080600000000000000", "hex");
const reply = () => Response.json({ data: [{ b64_json: png.toString("base64") }] });
function fixture(send = reply, verify = async () => true) {
  const calls = [], writes = [];
  const store = {
    exclusive: true, rememberKeys: true, vaultSession: { locked: false },
    imageProvider: () => writes.at(-1),
    async saveImageProvider(value) { await Promise.resolve(); writes.push(value); }
  };
  const service = createImageProvider({ store, verify, fetch: (...args) => { calls.push(args); return send(...args); } });
  return { service, store, calls, writes };
}

test("image key stays in the vault and the one authorized request, never the public selection or result", async () => {
  const { service, calls, writes } = fixture();
  assert.equal(service.current(), null);
  await service.save(cfg);
  assert.deepEqual(JSON.parse(writes[0]), cfg);
  assert.deepEqual(service.current(), { endpoint: cfg.endpoint, model: cfg.model, size: "512x512", ready: true });
  assert.equal(calls.length, 0);
  const output = await service.draw(input);
  assert.deepEqual(output, { bytes: new Uint8Array(png), width: 512, height: 512 });
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url, cfg.endpoint + "/images/generations");
  assert.equal(options.headers.Authorization, "Bearer " + cfg.key);
  assert.equal(options.redirect, "error");
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.cache, "no-store");
  assert.deepEqual(JSON.parse(options.body), { model: cfg.model, prompt: input.prompt, size: "512x512", n: 1, response_format: "b64_json" });
  await service.clear();
  assert.equal(writes.at(-1), null);
  await assert.rejects(service.draw(input));
  assert.equal(calls.length, 1);
});

test("missing key, wrong destination, plain remote HTTP, credentials in settings and changed origin or path never submit", async () => {
  const { service, calls, writes, store } = fixture();
  for (const endpoint of ["", "file:///test", "http://example.invalid", "https://user@host", cfg.endpoint + "?key=bad",
    cfg.endpoint + "/images/generations", cfg.endpoint + "/chat/completions", cfg.endpoint + "/" + cfg.key]) {
    await assert.rejects(service.save({ ...cfg, endpoint }));
  }
  for (const key of ["", "  ", null, cfg.model, "bad\nvalue"]) await assert.rejects(service.save({ ...cfg, key }));
  assert.equal(writes.length, 0);
  await service.save(cfg);
  for (const endpoint of ["https://other.invalid/custom/v1", cfg.endpoint + "/other", "", undefined]) {
    await assert.rejects(service.draw({ ...input, endpoint }));
  }
  await assert.rejects(service.draw({ ...input, model: "other" }));
  for (const [target, key, value] of [[store, "exclusive", false], [store, "rememberKeys", false], [store.vaultSession, "locked", true]]) {
    target[key] = value;
    await assert.rejects(service.draw(input));
    await assert.rejects(service.save(cfg));
    target[key] = !value;
  }
  writes.push(JSON.stringify({ ...cfg, key: "" }));
  await assert.rejects(service.draw(input));
  assert.equal(calls.length, 0);
  assert.equal(writes.length, 2);
});

test("redirect, failure, URL-only, invalid PNG and decode failures yield no output, retry, or state change", async () => {
  for (const send of [() => { throw new Error(cfg.key); }, () => new Response(null, { status: 500 }),
    () => Object.defineProperty(reply(), "url", { value: "https://other.invalid/" }),
    () => Response.json({ data: [{ url: "https://other.invalid/" }] }),
    () => Response.json({ data: [{ b64_json: png.subarray(0, 8).toString("base64") }] }), reply]) {
    const { service, calls, writes } = fixture(send, async () => send !== reply);
    await service.save(cfg);
    await assert.rejects(service.draw(input), e => !e.message.includes(cfg.key));
    assert.equal(calls.length, 1);
    assert.equal(writes.length, 1);
  }
});

test("four competing selections have one winner, revocation discards all four in-flight results", { timeout: 5000 }, async () => {
  for (let i = 0; i < 20; i++) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const { service, calls, writes } = fixture(async () => { await pending; return reply(); });
    const workers = [0, 1, 2, 3];
    const results = await Promise.allSettled(workers.map(n => service.save({ ...cfg, model: cfg.model + n })));
    assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected", "rejected", "rejected"]);
    assert.equal(writes.length, 1);
    const requests = workers.map(() => service.draw({ ...input, ...service.current() }));
    await service.clear();
    const restored = i % 2 === 0;
    if (restored) await service.save(JSON.parse(writes[0]));
    finish();
    const outcomes = await Promise.allSettled(requests);
    assert.equal(calls.length, 4);
    assert.equal(outcomes.filter(r => r.status === "rejected").length, 4);
    assert.equal(Boolean(service.current()), restored);
    assert.equal(writes.length, restored ? 3 : 2);
  }
});

test("stop, locking, changing the vault and revoking permission during decode discard a submitted result", async () => {
  for (const interrupt of [
    ({ controller }) => controller.abort(),
    ({ store }) => { store.vaultSession.locked = true; },
    ({ store }) => { store.vaultSession = { locked: false }; },
    ({ store }) => { store.rememberKeys = false; }
  ]) {
    const controller = new AbortController();
    const { service, store, calls } = fixture(reply, async () => {
      interrupt({ controller, store });
      return true;
    });
    await service.save(cfg);
    await assert.rejects(service.draw(input, { signal: controller.signal }));
    assert.equal(calls.length, 1);
  }
});

test("wrong dimensions and oversize image data fail before the browser decoder", async () => {
  const wrong = Buffer.from(png);
  wrong.writeUInt32BE(1024, 16);
  for (const bytes of [wrong, Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)])]) {
    let decodes = 0;
    const { service } = fixture(() => Response.json({ data: [{ b64_json: bytes.toString("base64") }] }), () => ++decodes);
    await service.save(cfg);
    await assert.rejects(service.draw(input));
    assert.equal(decodes, 0);
  }
});

test("a loopback service cannot redirect a real fetch to another origin, including on a 307", { timeout: 5000 }, async t => {
  const listen = async handler => {
    const server = createServer(handler);
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());
    return "http://127.0.0.1:" + server.address().port;
  };
  const visits = [];
  const other = await listen((request, response) => {
    visits.push("redirect destination");
    response.end();
  });
  const base = await listen((request, response) => {
    visits.push([request.url, request.headers.authorization === "Bearer " + cfg.key]);
    response.writeHead(307, { Location: other + "/images/generations" });
    response.end();
  });
  const service = createImageProvider({ store: fixture().store });
  await service.save({ ...cfg, endpoint: base });
  await assert.rejects(service.draw({ ...input, endpoint: base }));
  assert.deepEqual(visits, [["/images/generations", true]]);
});
