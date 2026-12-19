#!/usr/bin/env node
// A stand-in for Infra's T2616 session.sh, for rehearsing the phone legs on this host. NOT evidence:
// a headless desktop Chromium answers the same commands, and "cut" puts that browser offline.
//   rehearsal-session.mjs LANE start [HOURS] | ctl JSON | stop | cut [SECONDS [MODE]] | uncut
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [lane, command, ...rest] = process.argv.slice(2)
const sock = join(lane, 'run', 'ctl.sock')

function send(message) {
  return new Promise((done, fail) => {
    const socket = createConnection(sock)
    let text = ''
    socket.on('data', chunk => { text += chunk })
    socket.on('end', () => done(text.trim()))
    socket.on('error', fail)
    socket.end(JSON.stringify(message) + '\n')
  })
}

async function daemon() {
  const { chromium } = await import('playwright')
  const evidence = join(lane, 'evidence', 'session-' + new Date().toISOString().replace(/[-:.]/g, ''))
  mkdirSync(evidence, { recursive: true })
  const log = row => appendFileSync(join(evidence, 'drive.jsonl'), JSON.stringify({ t: Date.now(), ...row }) + '\n')
  log({ kind: 'lockdown', product: 'REHEARSAL desktop Chromium', os: process.platform })
  const profile = join(lane, 'profile')
  const context = await chromium.launchPersistentContext(profile, { headless: true, bypassCSP: true })
  const page = context.pages()[0]
  const ops = {
    get: async c => { await page.goto(c.url); return { url: page.url() } },
    js: async c => ({ value: await page.evaluate(([s, a]) => new Function(s)(...a), [c.script, c.args ?? []]) }),
    ajs: async c => ({ value: await page.evaluate(([s, a]) => new Promise(done => new Function(s)(...a, done)), [c.script, c.args ?? []]) }),
    tap: async c => { await page.locator(c.selector).first().click(); return { tapped: true } },
    shot: async c => { await page.screenshot({ path: join(evidence, c.name + '.png') }); return { shot: c.name } },
    reload: async () => { await page.reload(); return { reloaded: true } },
    offline: async c => { await context.setOffline(c.value); return { offline: c.value } },
    quit: async () => ({ quitting: true })
  }
  const server = createServer({ allowHalfOpen: true }, socket => {
    let text = ''
    socket.on('data', async chunk => {
      text += chunk
      if (!text.endsWith('\n')) return
      const c = JSON.parse(text)
      let answer
      try { answer = await ops[c.op](c) } catch (e) { answer = { error: e.name + ': ' + e.message.slice(0, 200) } }
      log({ kind: 'cmd', op: c.op })
      socket.end(JSON.stringify(answer) + '\n')
      if (c.op === 'quit') {
        server.close()
        await context.close()
        rmSync(profile, { recursive: true, force: true })
        process.exit(0)
      }
    })
  })
  rmSync(sock, { force: true })
  server.listen(sock)
}

if (command === 'daemon') await daemon()
else if (command === 'start') {
  mkdirSync(join(lane, 'run'), { recursive: true })
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), lane, 'daemon'],
    { detached: true, stdio: 'ignore' })
  child.unref()
  writeFileSync(join(lane, 'run', 'pid'), String(child.pid))
  for (let i = 0; i < 60 && !existsSync(sock); i++) await new Promise(r => setTimeout(r, 500))
  console.log('session up: ' + sock)
} else if (command === 'ctl') console.log(await send(JSON.parse(rest[0])))
else if (command === 'stop') { await send({ op: 'quit' }).catch(() => {}); console.log('stopped') }
else if (command === 'cut') console.log(await send({ op: 'offline', value: true }))
else if (command === 'uncut') console.log(await send({ op: 'offline', value: false }))
else { console.error('unknown command'); process.exit(2) }
