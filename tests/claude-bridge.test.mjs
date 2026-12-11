// Ponte com o Claude Code: token, Permitir/Negar pelo notch, sem resposta = terminal pergunta, settings.json preservado.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
const require = createRequire(import.meta.url)
const { createClaudeBridge, describe, HOOK_PS1, ALLOW, DENY, SCRIPT_NAME } = require("../electron/integrations/claude-bridge.cjs")

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aureon-claude-"))

function make(opts = {}) {
  const dir = tmp(), home = tmp()
  const notes = [], dismissed = []
  const bridge = createClaudeBridge({ dir, home, platform: "win32", notify: (n) => notes.push(n), dismissRef: (r) => dismissed.push(r), ...opts })
  return { dir, home, bridge, notes, dismissed }
}
const info = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "claude-bridge.json"), "utf8"))
const ask = (port, token, body, headers = {}) => fetch(`http://127.0.0.1:${port}/permission`, {
  method: "POST", headers: { "content-type": "application/json", "x-aureon-token": token, ...headers }, body: JSON.stringify(body),
})
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)) }
const REQ = { hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "npm test" }, cwd: "C:\\code\\aureon-hub", session_id: "s1" }

test("describe: comando, arquivo, site e MCP viram texto curto com o projeto", () => {
  assert.deepEqual(describe(REQ), { title: "Claude Code quer rodar um comando", body: "aureon-hub · npm test" })
  assert.equal(describe({ tool_name: "Edit", tool_input: { file_path: "C:/x/src/main.ts" }, cwd: "/home/a/proj" }).body, "proj · main.ts")
  assert.equal(describe({ tool_name: "WebFetch", tool_input: { url: "https://docs.x.com" } }).body, "https://docs.x.com")
  assert.equal(describe({ tool_name: "mcp__github__create_issue", tool_input: {} }).title, "Claude Code quer usar github · create_issue")
})

test("Permitir no notch devolve o JSON de allow; Negar devolve deny", async () => {
  const { dir, home, bridge, notes } = make()
  // a ponte só abre depois de conectar
  await bridge.install()
  const { port, token } = info(dir)
  const p1 = ask(port, token, REQ)
  await until(() => notes.length === 1)
  const n = notes[0]
  assert.equal(n.kind, "request"); assert.equal(n.target, "claude"); assert.equal(n.sticky, true)
  assert.deepEqual(n.actions.map((a) => a.id), ["allow", "deny"])
  assert.equal(bridge.decide(n.ref, "allow"), true)
  const r1 = await p1
  const t1 = await r1.text()
  assert.equal(t1, ALLOW)
  assert.equal(JSON.parse(t1).hookSpecificOutput.decision.behavior, "allow")
  assert.equal(bridge.decide(n.ref, "allow"), false) // não vale duas vezes

  const p2 = ask(port, token, REQ)
  await until(() => notes.length === 2)
  bridge.decide(notes[1].ref, "deny")
  const t2 = await (await p2).text()
  assert.equal(t2, DENY)
  assert.equal(/[^\x00-\x7f]/.test(t2), false) // sai em ASCII: o PowerShell não estraga o acento
  assert.equal(JSON.parse(t2).hookSpecificOutput.decision.message, "Negado pelo usuário no notch do Aureon Hub.")
  await bridge.uninstall()
  fs.rmSync(home, { recursive: true, force: true })
})

test("sem resposta: devolve vazio (o terminal pergunta) e tira o aviso do notch", async () => {
  const { dir, bridge, notes, dismissed } = make({ waitMs: 60 })
  await bridge.install()
  const { port, token } = info(dir)
  const r = await ask(port, token, REQ)
  assert.equal(r.status, 200)
  assert.equal(await r.text(), "")
  assert.deepEqual(dismissed, [notes[0].ref])
  await bridge.dispose()
})

test("token errado, navegador (Origin) e corpo grande são recusados sem aviso", async () => {
  const { dir, bridge, notes } = make()
  await bridge.install()
  const { port, token } = info(dir)
  assert.equal((await ask(port, "x".repeat(token.length), REQ)).status, 403)
  assert.equal((await ask(port, "", REQ)).status, 403)
  assert.equal((await ask(port, token, REQ, { origin: "https://evil.example" })).status, 404)
  const big = await fetch(`http://127.0.0.1:${port}/permission`, { method: "POST", headers: { "x-aureon-token": token }, body: "x".repeat(70 * 1024) }).catch(() => ({ status: 413 }))
  assert.equal(big.status, 413)
  assert.equal(notes.length, 0)
  await bridge.dispose()
})

test("conectar preserva o settings.json, é idempotente e desconectar tira só o do Aureon", async () => {
  const { dir, home, bridge } = make()
  const file = path.join(home, ".claude", "settings.json")
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const mine = { matcher: "Bash", hooks: [{ type: "command", command: "echo meu" }] }
  const original = { model: "opus", permissions: { allow: ["Bash(npm test)"] }, hooks: { PreToolUse: [mine], PermissionRequest: [mine] } }
  fs.writeFileSync(file, JSON.stringify(original))

  await bridge.install()
  await bridge.install()
  const s = JSON.parse(fs.readFileSync(file, "utf8"))
  assert.equal(s.model, "opus")
  assert.deepEqual(s.permissions, original.permissions)
  assert.deepEqual(s.hooks.PreToolUse, [mine])
  assert.equal(s.hooks.PermissionRequest.length, 2) // o da pessoa + um só do Aureon
  const ours = s.hooks.PermissionRequest[1].hooks[0]
  assert.equal(ours.command, "powershell.exe")
  assert.equal(ours.timeout, 60)
  assert.ok(ours.args.at(-1).endsWith(SCRIPT_NAME) && !ours.args.at(-1).includes("\\"))
  assert.ok(fs.existsSync(path.join(dir, SCRIPT_NAME)))
  assert.ok(fs.existsSync(file + ".aureon-backup"))
  assert.equal(bridge.status().installed, true)

  await bridge.uninstall()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), original)
  assert.equal(fs.existsSync(path.join(dir, SCRIPT_NAME)), false)
  assert.equal(fs.existsSync(path.join(dir, "claude-bridge.json")), false)
  assert.equal(bridge.status().installed, false)
})

test("settings.json com erro: não mexe e explica; sem settings.json cria do zero", async () => {
  const { home, bridge } = make()
  const file = path.join(home, ".claude", "settings.json")
  await bridge.install()
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8"))), ["hooks"])
  await bridge.uninstall()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {})
  fs.writeFileSync(file, "{ quebrado")
  await assert.rejects(bridge.install(), /erro de escrita/)
  assert.equal(fs.readFileSync(file, "utf8"), "{ quebrado")
})

test("o script do hook é ASCII, sempre sai com 0 e não leva caminho fixo", () => {
  assert.equal(/[^\x00-\x7f]/.test(HOOK_PS1), false)
  assert.match(HOOK_PS1, /exit 0\s*$/)
  assert.match(HOOK_PS1, /\$PSScriptRoot/)
  assert.match(HOOK_PS1, /UseProxy = \$false/)
})

test("fora do Windows não conecta", async () => {
  const { bridge } = make({ platform: "linux" })
  await assert.rejects(bridge.install(), /só para Windows/)
})
