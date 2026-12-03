import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { witnessPermit } from '../scripts/t33-witness.mjs';

const file = fileURLToPath(new URL('../scripts/t33-witness-permit.py', import.meta.url));
const window = 1796310720000;
const scratch = join(process.env.PLC_CRASH_SCRATCH_ROOT || tmpdir(), 'scratch-t33-permit-');
const rounds = 20;

function worker(code, args) {
  const child = spawn('/usr/bin/python3', ['-u', '-c', code, file, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const chunks = [];
  const errors = [];
  child.stdout.on('data', value => chunks.push(value));
  child.stderr.on('data', value => errors.push(value));
  const first = once(child.stdout, 'data');
  const done = once(child, 'close').then(([code, signal]) => ({
    code, signal, output: Buffer.concat(chunks).toString(), errors: Buffer.concat(errors).toString(),
  }));
  return { child, first, done };
}

const load = `import importlib.util, sys
spec=importlib.util.spec_from_file_location("witness",sys.argv[1])
module=importlib.util.module_from_spec(spec)
sys.dont_write_bytecode=True
spec.loader.exec_module(module)
from pathlib import Path
root=Path(sys.argv[2])
window=sys.argv[3]
`;

test('twenty simultaneous manual/replacement races preserve one original and atomic readback', {
  timeout: 120000,
}, async () => {
  const base = await mkdtemp(scratch);
  const code = load + `import json
sys.stdin.readline()
driver=sys.argv[4]
if driver:
    permit=module.transact(root,window,"reserve",driver)
    if permit["allowed"]:
        permit=module.transact(root,window,"dispatch",driver,driver+"-original")
else:
    permit=module.transact(root,window,"read")
print(json.dumps(permit))`;
  try {
    for (let round = 0; round < rounds; round++) {
      const directory = join(base, String(round));
      const originalIds = ['manual-one', 'scheduled-two', 'fallback-three', 'late-firefox'];
      const actors = [...originalIds, ''].map(id => worker(code, [directory, String(window), id]));
      for (const actor of actors) actor.child.stdin.end('go\n');
      const exits = await Promise.all(actors.map(actor => actor.done));
      const results = exits.map(({ code, output, errors }) => {
        assert.equal(code, 0, errors);
        return JSON.parse(output);
      });
      const writes = results.slice(0, originalIds.length);
      const winners = writes.filter(value => value.allowed);
      assert.equal(winners.length, 1);
      const id = winners[0].original;
      assert.ok(writes.every(value => value.original === null || value.original === id));
      assert.ok(results.at(-1).original === null || results.at(-1).original === id);
      const driver = id.slice(0, -'-original'.length);
      assert.deepEqual(JSON.parse(await readFile(join(directory, window + '.json'))),
        { window: String(window), driver, original: id });
      assert.deepEqual(witnessPermit(directory, window, driver).dispatch(id),
        { allowed: false, reserved: true, original: id });
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('twenty SIGKILL boundaries permit recovery before commit and refuse replacement after commit', {
  timeout: 120000,
}, async () => {
  const base = await mkdtemp(scratch);
  const code = load + `import time
replace = module.os.replace
def stop_before(*args):
    print("prepared")
    time.sleep(120)
if sys.argv[4] == "before":
    module.os.replace = stop_before
module.transact(root,window,"reserve","terminated-driver")
if sys.argv[4] == "after-dispatch":
    module.transact(root,window,"dispatch","terminated-driver","first-original")
print("committed")
time.sleep(120)`;
  try {
    for (let round = 0; round < rounds; round++) {
      for (const boundary of ['before', 'after-reserve', 'after-dispatch']) {
        const directory = join(base, round + '-' + boundary);
        const actor = worker(code, [directory, String(window), boundary]);
        const stopped = Promise.race([actor.first, actor.done.then(() => assert.fail('driver exited before marker'))]);
        try {
          const [marker] = await stopped;
          assert.equal(String(marker).trim(), boundary === 'before' ? 'prepared' : 'committed');
        } finally {
          actor.child.kill('SIGKILL');
          await actor.done;
        }
        const allowed = boundary === 'before';
        const original = boundary === 'after-dispatch' ? 'first-original' : null;
        const replacement = witnessPermit(directory, window, 'replacement-driver');
        assert.deepEqual(replacement.reserve(), { allowed, reserved: true, original });
        assert.deepEqual(replacement.read(), { allowed: false, reserved: true, original });
        if (!allowed) {
          assert.deepEqual(replacement.dispatch('replacement-original'),
            { allowed: false, reserved: true, original });
        }
      }
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});
