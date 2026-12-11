"use strict"
// Ações da Aureon: a IA pode pedir, no fim da resposta, coisas de uma lista fechada (abrir um programa do Iniciar,
// abrir um site, pesquisar, controlar a música, mudar o volume, criar lembretes). Nada fora da lista é executado:
// nenhum comando de terminal, nenhum arquivo. Sites só https. Programas só os do Iniciar do Windows.
const fs = require("node:fs")
const path = require("node:path")
const { spawn, execFile } = require("node:child_process")

/** o que a IA fica sabendo que pode fazer (vai junto com as instruções) */
const ACTIONS_PROMPT =
  "Você pode FAZER coisas no PC. Quando a pessoa pedir uma ação, responda curto (ex.: \"Abrindo o Spotify.\") e, no FIM " +
  "da resposta, escreva a ação numa linha própria, exatamente assim: [[acao {json}]]. Ações possíveis (só estas):\n" +
  "[[acao {\"tipo\":\"abrir\",\"app\":\"spotify\"}]] abre um programa pelo nome.\n" +
  "[[acao {\"tipo\":\"site\",\"url\":\"https://youtube.com\"}]] abre um site.\n" +
  "[[acao {\"tipo\":\"pesquisar\",\"texto\":\"previsão do tempo em São Paulo\"}]] pesquisa na web (use para notícias, clima, preços e qualquer coisa atual).\n" +
  "[[acao {\"tipo\":\"musica\",\"comando\":\"tocar|pausar|proxima|anterior\"}]] controla a música que está tocando.\n" +
  "[[acao {\"tipo\":\"volume\",\"nivel\":40}]] volume de 0 a 100; ou {\"tipo\":\"volume\",\"mudar\":\"+10\"}, \"-10\", \"mudo\" ou \"som\".\n" +
  "[[acao {\"tipo\":\"lembrete\",\"minutos\":20,\"texto\":\"tirar o bolo do forno\"}]] ou com \"hora\":\"18:30\" no lugar de minutos.\n" +
  "[[acao {\"tipo\":\"cancelar_lembretes\"}]] apaga os lembretes.\n" +
  "Só use uma ação quando a pessoa pedir. Para perguntas comuns, não escreva ação nenhuma."

/** separa as ações do texto, também enquanto a resposta ainda chega (o texto visível nunca mostra o [[acao ...]]) */
function createActionFilter() {
  let raw = "", shown = 0
  return {
    /** recebe um pedaço e devolve só o que pode aparecer agora */
    push(d) {
      raw += d
      const visible = visibleText(raw, false)
      const out = visible.slice(shown)
      shown = visible.length
      return out
    },
    finish() { return { text: visibleText(raw, true), actions: parseActions(raw) } },
  }
}

function visibleText(raw, final) {
  let t = raw.replace(/\[\[\s*a[çc][ãa]o[\s\S]*?\]\]/gi, "")
  // pedaço de ação ainda chegando: segura a partir do "[["
  const open = t.lastIndexOf("[[")
  if (open >= 0) t = t.slice(0, open)
  else if (!final && t.endsWith("[")) t = t.slice(0, -1)
  return final ? t.replace(/\n{3,}/g, "\n\n").trim() : t
}

function parseActions(raw) {
  const out = []
  for (const m of raw.matchAll(/\[\[\s*a[çc][ãa]o\s*(\{[\s\S]*?\})\s*\]\]/gi)) {
    try { const a = JSON.parse(m[1]); if (a && typeof a.tipo === "string") out.push(a) } catch { /* ação mal escrita: ignora */ }
    if (out.length >= 4) break
  }
  return out
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()

/** programa mais parecido com o nome pedido (exato > começa com > contém > palavras) */
function matchApp(apps, wanted) {
  const w = norm(wanted)
  if (!w) return null
  const scored = []
  for (const a of apps) {
    const n = norm(a.Name)
    let sc = -1
    if (n === w) sc = 0
    else if (n.startsWith(w)) sc = 1
    else if (n.includes(" " + w) || n.includes(w)) sc = 2
    else if (w.split(" ").every((p) => n.includes(p))) sc = 3
    if (sc >= 0) scored.push({ a, sc, len: n.length })
  }
  scored.sort((x, y) => x.sc - y.sc || x.len - y.len)
  return scored[0]?.a ?? null
}

// nomes do dia a dia que não são o nome do programa no Iniciar
const ALIASES = {
  "explorador": "explorer.exe", "explorador de arquivos": "explorer.exe", "arquivos": "explorer.exe", "pastas": "explorer.exe",
  "configuracoes": "ms-settings:", "configuracao": "ms-settings:", "ajustes": "ms-settings:",
  "calculadora": "calc.exe", "bloco de notas": "notepad.exe", "notepad": "notepad.exe",
  "gerenciador de tarefas": "taskmgr.exe", "terminal": "wt.exe", "prompt": "cmd.exe", "cmd": "cmd.exe",
}

function createActions({ platform = process.platform, dir, openExternal, media, notify, run = runPs, now = () => Date.now(), launcher = null }) {
  let appsCache = null, appsAt = 0
  const remindersFile = path.join(dir, "lembretes.json")
  let reminders = []
  const timers = new Map()

  async function startApps() {
    if (appsCache && now() - appsAt < 10 * 60000) return appsCache
    const out = await run("Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress")
    let list = []
    try { list = JSON.parse(out || "[]") } catch { list = [] }
    appsCache = (Array.isArray(list) ? list : [list]).filter((a) => a && a.Name && a.AppID)
    appsAt = now()
    return appsCache
  }

  function launch(target) {
    if (launcher) return launcher(target)
    if (platform !== "win32") return
    const p = spawn("explorer.exe", [target], { detached: true, stdio: "ignore", windowsHide: true })
    p.on("error", () => {}); p.unref()
  }

  async function openApp(name) {
    const alias = ALIASES[norm(name)]
    if (alias) { launch(alias); return `Abri ${name}.` }
    const app = matchApp(await startApps(), name)
    if (!app) throw new Error(`Não achei "${name}" nos programas do Iniciar.`)
    launch("shell:AppsFolder\\" + app.AppID)
    return `Abri ${app.Name}.`
  }

  async function music(cmd) {
    const map = { tocar: "play", play: "play", pausar: "pause", pause: "pause", parar: "pause", alternar: "toggle", proxima: "next", próxima: "next", pular: "next", anterior: "prev", voltar: "prev" }
    const c = map[norm(cmd)] || map[cmd]
    if (!c) throw new Error("Comando de música desconhecido.")
    // a leitura da mídia só roda enquanto alguém olha: liga um instante, manda o comando e desliga
    const snap = media.subscribe("assistant")
    try {
      let sessions = snap?.sessions || []
      for (let i = 0; i < 20 && !sessions.length; i++) { await new Promise((r) => setTimeout(r, 150)); sessions = media.subscribe("assistant")?.sessions || sessions }
      const s = sessions.find((x) => x.primary) || sessions[0]
      if (!s) throw new Error("Nenhuma música aberta agora.")
      if ((c === "play" && s.playing) || (c === "pause" && !s.playing)) return c === "play" ? "A música já está tocando." : "A música já está pausada."
      const ok = media.command(c === "play" || c === "pause" ? "toggle" : c, s.app)
      if (!ok) throw new Error("O player não aceitou o comando.")
      return { play: "Música tocando.", pause: "Música pausada.", toggle: "Pronto.", next: "Próxima música.", prev: "Música anterior." }[c]
    } finally { setTimeout(() => media.unsubscribe("assistant"), 4000) }
  }

  async function volume(a) {
    if (platform !== "win32") throw new Error("Volume só no Windows.")
    const mode = a.nivel !== undefined ? "set" : a.mudar === "mudo" ? "mute" : a.mudar === "som" ? "unmute" : "step"
    if (mode === "set" && !Number.isFinite(Number(a.nivel))) throw new Error("Qual volume? Diga de 0 a 100.")
    const val = mode === "set" ? Math.max(0, Math.min(100, Math.round(Number(a.nivel)))) : mode === "step" ? Math.max(-100, Math.min(100, Math.round(Number(String(a.mudar).replace(/[^-+\d]/g, "")) || 0))) : 0
    if (mode === "step" && !val) throw new Error("Quanto mudar o volume?")
    const out = await run(VOLUME_PS(mode, val))
    const now_ = Number(String(out).trim())
    return mode === "mute" ? "Som mudo." : mode === "unmute" ? "Som ligado." : Number.isFinite(now_) ? `Volume em ${now_}%.` : "Volume ajustado."
  }

  // ── lembretes (guardados no disco; voltam se o app reiniciar) ──
  function saveReminders() { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(remindersFile, JSON.stringify(reminders)) } catch { /* sem disco */ } }
  function arm(r) {
    clearTimeout(timers.get(r.id))
    const ms = Math.max(0, r.at - now())
    timers.set(r.id, setTimeout(() => {
      reminders = reminders.filter((x) => x.id !== r.id); timers.delete(r.id); saveReminders()
      notify({ kind: "alert", title: "Lembrete da Aureon", body: r.text, sticky: true })
    }, Math.min(ms, 2147483000)))
  }
  function loadReminders() {
    try { reminders = JSON.parse(fs.readFileSync(remindersFile, "utf8")).filter((r) => r && r.at && r.text) } catch { reminders = [] }
    for (const r of reminders) arm(r)
  }
  function addReminder(a) {
    const text = String(a.texto || a.text || "").slice(0, 160).trim() || "Lembrete"
    let at
    if (a.hora && /^\d{1,2}:\d{2}$/.test(a.hora)) {
      const [h, m] = a.hora.split(":").map(Number)
      const d = new Date(now()); d.setHours(h, m, 0, 0)
      if (d.getTime() <= now()) d.setDate(d.getDate() + 1)
      at = d.getTime()
    } else {
      const min = Number(a.minutos)
      if (!Number.isFinite(min) || min <= 0 || min > 60 * 24 * 7) throw new Error("Em quantos minutos?")
      at = now() + min * 60000
    }
    const r = { id: "r" + now().toString(36) + Math.random().toString(36).slice(2, 6), at, text }
    reminders.push(r); saveReminders(); arm(r)
    const when = new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    return `Lembrete às ${when}: ${text}.`
  }

  async function runOne(a) {
    switch (a.tipo) {
      case "abrir": return openApp(String(a.app || a.nome || ""))
      case "site": {
        const url = String(a.url || "")
        if (!/^https:\/\/[^\s]+$/i.test(url)) throw new Error("Só abro sites https.")
        await openExternal(url); return "Site aberto."
      }
      case "pesquisar": {
        const q = String(a.texto || a.q || "").slice(0, 300).trim()
        if (!q) throw new Error("Pesquisar o quê?")
        await openExternal("https://www.google.com/search?q=" + encodeURIComponent(q)); return "Pesquisa aberta no navegador."
      }
      case "musica": return music(String(a.comando || ""))
      case "volume": return volume(a)
      case "lembrete": return addReminder(a)
      case "cancelar_lembretes": {
        for (const t of timers.values()) clearTimeout(t)
        timers.clear(); const n = reminders.length; reminders = []; saveReminders()
        return n ? `Apaguei ${n} lembrete(s).` : "Não havia lembretes."
      }
      default: throw new Error("Ação desconhecida.")
    }
  }

  async function execute(list) {
    const results = []
    for (const a of (Array.isArray(list) ? list : []).slice(0, 4)) {
      try { results.push({ ok: true, label: String(await runOne(a)) }) }
      catch (e) { results.push({ ok: false, label: String(e.message || e).slice(0, 160) }) }
    }
    return results
  }

  loadReminders()
  return { execute, reminders: () => reminders.slice(), dispose() { for (const t of timers.values()) clearTimeout(t); timers.clear() } }
}

function runPs(script) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") return resolve("")
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + script],
      { windowsHide: true, timeout: 15000, maxBuffer: 4 << 20 }, (err, out) => (err ? reject(new Error("O Windows não respondeu.")) : resolve(String(out))))
  })
}

/** volume do Windows pelo Core Audio (nível exato, passo, mudo) */
const VOLUME_PS = (mode, val) => `Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { int a(); int b(); int c(); int d(); int SetMasterVolumeLevelScalar(float l, Guid g); int e(); int GetMasterVolumeLevelScalar(out float l); int f(); int g(); int h(); int i(); int SetMute(bool m, Guid g); int GetMute(out bool m); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
public static class AureonVol {
  static IAudioEndpointVolume Ep() { var en = (IMMDeviceEnumerator)new MMDeviceEnumerator(); IMMDevice d; en.GetDefaultAudioEndpoint(0, 1, out d);
    var id = typeof(IAudioEndpointVolume).GUID; object o; d.Activate(ref id, 23, IntPtr.Zero, out o); return (IAudioEndpointVolume)o; }
  public static int Run(string mode, int v) { var ep = Ep(); float cur; ep.GetMasterVolumeLevelScalar(out cur);
    if (mode == "mute") { ep.SetMute(true, Guid.Empty); return (int)Math.Round(cur * 100); }
    if (mode == "unmute") { ep.SetMute(false, Guid.Empty); return (int)Math.Round(cur * 100); }
    float n = mode == "set" ? v / 100f : Math.Max(0f, Math.Min(1f, cur + v / 100f));
    ep.SetMute(false, Guid.Empty); ep.SetMasterVolumeLevelScalar(n, Guid.Empty); return (int)Math.Round(n * 100); }
}
'@
[AureonVol]::Run('${mode}', ${Number(val) | 0})`

module.exports = { createActions, createActionFilter, parseActions, visibleText, matchApp, ACTIONS_PROMPT, VOLUME_PS }
