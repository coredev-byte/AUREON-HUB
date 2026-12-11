"use strict"
// Ponte com o Claude Code: quando o Claude Code (no terminal) vai pedir permissão para usar uma ferramenta,
// o hook "PermissionRequest" pergunta aqui primeiro. O pedido aparece no notch com Permitir / Negar.
// Sem resposta no notch (ou com o Aureon fechado), o Claude Code mostra o pedido normal no terminal: nada é
// aprovado sozinho. Só ouve em 127.0.0.1, exige um token que muda a cada abertura e só vale para um pedido.
// A ligação só existe depois que a pessoa clica em "Conectar" (o Aureon escreve o hook no settings.json do
// Claude Code, com backup) e sai inteira em "Desconectar".
const fs = require("node:fs")
const path = require("node:path")
const http = require("node:http")
const crypto = require("node:crypto")

const SCRIPT_NAME = "aureon-claude-permission.ps1"
const MAX_BODY = 64 * 1024
const MAX_PENDING = 8

// o Windows PowerShell 5.1 vem em todo Windows; lê o pedido do Claude Code, pergunta ao Aureon e devolve
// exatamente o que o Aureon responder (ou nada, e aí o Claude Code pergunta no terminal). Sempre sai com 0.
const HOOK_PS1 = `# Aureon Hub: pergunta no notch antes do Claude Code mostrar o pedido de permissao.
# Sem resposta, nao imprime nada e o Claude Code pergunta no terminal, como sempre.
$ErrorActionPreference = 'Stop'
try {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
  $raw = [Console]::In.ReadToEnd()
  $cfg = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'claude-bridge.json') | ConvertFrom-Json
  Add-Type -AssemblyName System.Net.Http
  $handler = New-Object System.Net.Http.HttpClientHandler
  $handler.UseProxy = $false
  $client = New-Object System.Net.Http.HttpClient($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(58)
  $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, ('http://127.0.0.1:' + $cfg.port + '/permission'))
  $req.Headers.Add('X-Aureon-Token', [string]$cfg.token)
  $req.Content = New-Object System.Net.Http.StringContent($raw, (New-Object System.Text.UTF8Encoding $false), 'application/json')
  $res = $client.SendAsync($req).GetAwaiter().GetResult()
  if ($res.IsSuccessStatusCode) {
    $out = $res.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if ($out) { [Console]::Out.Write($out) }
  }
} catch { }
exit 0
`

const ascii = (s) => s.replace(/[\u0080-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
const ALLOW = ascii(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }))
const DENY = ascii(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Negado pelo usuário no notch do Aureon Hub.", interrupt: false } } }))

const VERBS = {
  Bash: "rodar um comando", PowerShell: "rodar um comando", Edit: "editar um arquivo", MultiEdit: "editar um arquivo",
  Write: "criar um arquivo", NotebookEdit: "editar um notebook", Read: "ler um arquivo", WebFetch: "abrir um site",
  WebSearch: "pesquisar na web", Glob: "procurar arquivos", Grep: "procurar nos arquivos",
}
const base = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || ""
const oneLine = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n)

/** o que o notch mostra: o que vai acontecer e em qual projeto */
function describe(req) {
  const tool = oneLine(req?.tool_name, 60) || "uma ferramenta"
  const i = req?.tool_input && typeof req.tool_input === "object" ? req.tool_input : {}
  let detail = ""
  if (typeof i.command === "string") detail = i.command
  else if (typeof i.file_path === "string") detail = base(i.file_path)
  else if (typeof i.notebook_path === "string") detail = base(i.notebook_path)
  else if (typeof i.url === "string") detail = i.url
  else if (typeof i.query === "string") detail = i.query
  else if (typeof i.pattern === "string") detail = i.pattern
  else { const v = Object.values(i).find((x) => typeof x === "string"); if (v) detail = v }
  const verb = VERBS[tool] || (tool.startsWith("mcp__") ? `usar ${tool.split("__").slice(1).join(" · ")}` : `usar ${tool}`)
  const project = base(req?.cwd)
  return {
    title: oneLine(`Claude Code quer ${verb}`, 80),
    body: oneLine((project ? project + " · " : "") + (detail || tool), 200),
  }
}

// ── settings.json do Claude Code ──
function readSettings(file) {
  let text
  try { text = fs.readFileSync(file, "utf8") } catch (e) { if (e.code === "ENOENT") return {}; throw new Error("Não consegui ler o settings.json do Claude Code.") }
  if (!text.trim()) return {}
  let data
  try { data = JSON.parse(text.replace(/^﻿/, "")) } catch { throw new Error("O settings.json do Claude Code tem um erro de escrita. Não mexi nele.") }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("O settings.json do Claude Code não está no formato esperado. Não mexi nele.")
  return data
}
function writeSettings(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (fs.existsSync(file)) fs.copyFileSync(file, file + ".aureon-backup")
  const tmp = file + ".aureon-tmp"
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n")
  fs.renameSync(tmp, file)
}
const isOurs = (hook) => hook && typeof hook === "object" &&
  [hook.command, ...(Array.isArray(hook.args) ? hook.args : [])].some((x) => typeof x === "string" && x.includes(SCRIPT_NAME))
/** tira só o que é do Aureon; o resto do arquivo fica como estava */
function withoutOurs(data) {
  const hooks = data.hooks && typeof data.hooks === "object" ? data.hooks : null
  if (!hooks || !Array.isArray(hooks.PermissionRequest)) return data
  const groups = hooks.PermissionRequest
    .map((g) => (g && Array.isArray(g.hooks) ? { ...g, hooks: g.hooks.filter((x) => !isOurs(x)) } : g))
    .filter((g) => !(g && Array.isArray(g.hooks) && g.hooks.length === 0))
  const next = { ...hooks }
  if (groups.length) next.PermissionRequest = groups
  else delete next.PermissionRequest
  const out = { ...data }
  if (Object.keys(next).length) out.hooks = next
  else delete out.hooks
  return out
}
const hasOurs = (data) => Array.isArray(data?.hooks?.PermissionRequest) &&
  data.hooks.PermissionRequest.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurs))

function createClaudeBridge({ dir, home, notify, dismissRef, platform = process.platform, waitMs = 55000 }) {
  const scriptFile = path.join(dir, SCRIPT_NAME)
  const infoFile = path.join(dir, "claude-bridge.json")
  const settingsFile = path.join(home, ".claude", "settings.json")
  const pending = new Map() // ref -> finish(decision)
  let server = null, token = "", port = 0

  function finishAll() { for (const f of [...pending.values()]) f("none") }

  function handle(req, res) {
    const end = (code, body = "") => { if (!res.headersSent) { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(body) } }
    // só o script do hook: nada de navegador (Origin) nem outro host (DNS rebinding)
    if (req.method !== "POST" || req.url !== "/permission" || req.headers.origin || req.headers.host !== `127.0.0.1:${port}`) return end(404)
    const got = Buffer.from(String(req.headers["x-aureon-token"] || ""))
    const want = Buffer.from(token)
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return end(403)
    if (pending.size >= MAX_PENDING) return end(200)
    const chunks = []
    let size = 0
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { end(413); req.destroy() } else chunks.push(c) })
    req.on("end", () => {
      if (size > MAX_BODY) return
      let body
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")) } catch { return end(400) }
      const ref = "claude-" + crypto.randomBytes(9).toString("hex")
      const { title, body: text } = describe(body)
      let timer = null, done = false
      const finish = (decision) => {
        if (done) return
        done = true
        clearTimeout(timer); pending.delete(ref)
        if (decision === "none") dismissRef(ref)
        end(200, decision === "allow" ? ALLOW : decision === "deny" ? DENY : "")
      }
      pending.set(ref, finish)
      timer = setTimeout(() => finish("none"), waitMs)
      // o terminal respondeu antes (ou o Claude Code foi fechado): tira o aviso do notch
      res.on("close", () => finish("none"))
      notify({
        kind: "request", title, body: text, sticky: true, target: "claude", ref,
        actions: [{ id: "allow", label: "Permitir" }, { id: "deny", label: "Negar" }],
      })
    })
  }

  function start() {
    if (server) return Promise.resolve(port)
    token = crypto.randomBytes(24).toString("hex")
    return new Promise((resolve, reject) => {
      const s = http.createServer(handle)
      s.on("error", (e) => { server = null; reject(e) })
      s.listen(0, "127.0.0.1", () => {
        server = s
        port = s.address().port
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(infoFile, JSON.stringify({ port, token }))
        resolve(port)
      })
    })
  }

  function stop() {
    finishAll()
    const s = server
    server = null; token = ""; port = 0
    try { fs.rmSync(infoFile, { force: true }) } catch { /* já saiu */ }
    return new Promise((r) => (s ? s.close(() => r()) : r()))
  }

  function installed() {
    try { return hasOurs(readSettings(settingsFile)) && fs.existsSync(scriptFile) } catch { return false }
  }

  return {
    /** resposta vinda do botão no notch */
    decide(ref, action) {
      const f = pending.get(String(ref))
      if (!f) return false
      f(action === "allow" ? "allow" : "deny")
      return true
    },
    status: () => ({ installed: installed(), running: !!server, pending: pending.size, settingsFile, available: platform === "win32" }),
    /** liga ao abrir o app só se a pessoa já tinha conectado */
    async autoStart() { if (installed()) await start().catch(() => {}) },
    async install() {
      if (platform !== "win32") throw new Error("A ponte com o Claude Code é só para Windows.")
      const data = withoutOurs(readSettings(settingsFile))
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(scriptFile, HOOK_PS1)
      const hooks = data.hooks && typeof data.hooks === "object" ? { ...data.hooks } : {}
      const list = Array.isArray(hooks.PermissionRequest) ? hooks.PermissionRequest.slice() : []
      list.push({
        matcher: "*",
        hooks: [{
          type: "command", command: "powershell.exe",
          args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile.replace(/\\/g, "/")],
          timeout: 60,
        }],
      })
      hooks.PermissionRequest = list
      writeSettings(settingsFile, { ...data, hooks })
      await start()
      return this.status()
    },
    async uninstall() {
      let data = null
      try { data = readSettings(settingsFile) } catch (e) { await stop(); throw e }
      if (hasOurs(data)) writeSettings(settingsFile, withoutOurs(data))
      try { fs.rmSync(scriptFile, { force: true }) } catch { /* já saiu */ }
      await stop()
      return this.status()
    },
    dispose: () => stop(),
    _port: () => port,
  }
}

module.exports = { createClaudeBridge, describe, withoutOurs, hasOurs, HOOK_PS1, ALLOW, DENY, SCRIPT_NAME }
