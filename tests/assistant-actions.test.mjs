// Ações da Aureon: o [[acao ...]] some do texto (também no meio do streaming), só a lista fechada é executada.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createRequire } from "node:module"
const require = createRequire(import.meta.url)
const { createActions, createActionFilter, parseActions, matchApp, VOLUME_PS } = require("../electron/integrations/assistant-actions.cjs")

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aureon-act-"))

test("filtro: a ação nunca aparece, nem quebrada em pedaços", () => {
  const f = createActionFilter()
  const parts = ["Abrindo o ", "Spotify.", "\n[", "[ac", "ao {\"tipo\":\"abr", "ir\",\"app\":\"spotify\"}", "]]"]
  let seen = ""
  for (const p of parts) seen += f.push(p)
  assert.equal(seen.includes("["), false)
  assert.equal(seen.trim(), "Abrindo o Spotify.")
  const { text, actions } = f.finish()
  assert.equal(text, "Abrindo o Spotify.")
  assert.deepEqual(actions, [{ tipo: "abrir", app: "spotify" }])
})

test("filtro: texto comum com colchete único passa inteiro no fim", () => {
  const f = createActionFilter()
  let seen = f.push("Use a tecla [")
  seen += f.push("Ctrl] para isso.")
  assert.equal(seen, "Use a tecla [Ctrl] para isso.")
  assert.deepEqual(f.finish().actions, [])
})

test("parseActions: ignora JSON quebrado, aceita ação com acento e no máximo 4", () => {
  const raw = "ok [[ação {\"tipo\":\"site\",\"url\":\"https://a.com\"}]] [[acao {quebrado}]] " +
    Array.from({ length: 6 }, (_, i) => `[[acao {"tipo":"volume","nivel":${i}}]]`).join("")
  const a = parseActions(raw)
  assert.equal(a.length, 4)
  assert.equal(a[0].tipo, "site")
})

test("matchApp: exato > começa com > contém, sem acento e sem caixa", () => {
  const apps = [{ Name: "Spotify Premium Helper", AppID: "x" }, { Name: "Spotify", AppID: "s" }, { Name: "Configurações", AppID: "c" }, { Name: "Google Chrome", AppID: "g" }]
  assert.equal(matchApp(apps, "spotify").AppID, "s")
  assert.equal(matchApp(apps, "CONFIGURACOES").AppID, "c")
  assert.equal(matchApp(apps, "chrome").AppID, "g")
  assert.equal(matchApp(apps, "photoshop"), null)
})

function make(extra = {}) {
  const opened = [], notes = [], scripts = [], launched = []
  const media = { subs: 0, cmds: [], subscribe() { this.subs++; return { sessions: [{ app: "Spotify.exe", primary: true, playing: true }] } }, unsubscribe() { this.subs-- }, command(c, app) { this.cmds.push([c, app]); return true } }
  const acts = createActions({
    platform: "win32", dir: tmp(), media, launcher: (t) => launched.push(t),
    openExternal: async (u) => { opened.push(u) },
    notify: (n) => notes.push(n),
    run: async (s) => { scripts.push(s); return s.startsWith("Get-StartApps") ? JSON.stringify([{ Name: "Spotify", AppID: "SpotifyAB.Spotify" }]) : "35" },
    ...extra,
  })
  return { acts, opened, notes, scripts, media, launched }
}

test("site só https; pesquisa vira Google; tipo desconhecido falha sem executar nada", async () => {
  const { acts, opened } = make()
  const r = await acts.execute([
    { tipo: "site", url: "http://inseguro.com" },
    { tipo: "site", url: "https://youtube.com" },
    { tipo: "pesquisar", texto: "clima em sp" },
    { tipo: "terminal", cmd: "del *" },
  ])
  assert.deepEqual(r.map((x) => x.ok), [false, true, true, false])
  assert.deepEqual(opened, ["https://youtube.com", "https://www.google.com/search?q=clima%20em%20sp"])
  acts.dispose()
})

test("música: pausar manda toggle ao player que toca; tocar o que já toca não faz nada", async () => {
  const { acts, media } = make()
  const [a, b] = await acts.execute([{ tipo: "musica", comando: "pausar" }, { tipo: "musica", comando: "tocar" }])
  assert.equal(a.ok, true); assert.equal(b.label, "A música já está tocando.")
  assert.deepEqual(media.cmds, [["toggle", "Spotify.exe"]])
  acts.dispose()
})

test("volume: nível limitado a 0..100 e o script recebe só número", async () => {
  const { acts, scripts } = make()
  const [r] = await acts.execute([{ tipo: "volume", nivel: "250; rm -rf" }])
  assert.equal(r.ok, false) // não é número: NaN não vira comando
  const [ok] = await acts.execute([{ tipo: "volume", nivel: 140 }])
  assert.equal(ok.label, "Volume em 35%.")
  assert.match(scripts.at(-1), /Run\('set', 100\)$/)
  assert.match(VOLUME_PS("step", "-10x"), /Run\('step', 0\)$/)
  acts.dispose()
})

test("abrir: acha pelo Iniciar e avisa quando não existe", async () => {
  const { acts, launched } = make()
  const [a, b, c] = await acts.execute([{ tipo: "abrir", app: "spotify" }, { tipo: "abrir", app: "photoshop" }, { tipo: "abrir", app: "Calculadora" }])
  assert.equal(a.label, "Abri Spotify.")
  assert.equal(c.ok, true)
  assert.deepEqual(launched, ["shell:AppsFolder\\SpotifyAB.Spotify", "calc.exe"])
  assert.equal(b.ok, false)
  acts.dispose()
})

test("lembrete: dispara no notch, fica salvo no disco e some depois", async () => {
  const dir = tmp()
  let t = 1_000_000
  const notes = []
  const a1 = createActions({ platform: "win32", dir, media: {}, openExternal: async () => {}, notify: (n) => notes.push(n), run: async () => "", now: () => t })
  const [r] = await a1.execute([{ tipo: "lembrete", minutos: 0.001, texto: "tirar o bolo" }])
  assert.equal(r.ok, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "lembretes.json"), "utf8")).length, 1)
  await new Promise((res) => setTimeout(res, 120))
  assert.equal(notes.length, 1)
  assert.equal(notes[0].body, "tirar o bolo")
  assert.equal(notes[0].sticky, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "lembretes.json"), "utf8")).length, 0)
  const [bad] = await a1.execute([{ tipo: "lembrete", minutos: -5 }])
  assert.equal(bad.ok, false)
  a1.dispose()
})

test("lembrete: volta depois de reiniciar o app e pode ser cancelado", async () => {
  const dir = tmp()
  const a1 = createActions({ platform: "win32", dir, media: {}, openExternal: async () => {}, notify: () => {}, run: async () => "" })
  await a1.execute([{ tipo: "lembrete", minutos: 30, texto: "reunião" }])
  a1.dispose()
  const a2 = createActions({ platform: "win32", dir, media: {}, openExternal: async () => {}, notify: () => {}, run: async () => "" })
  assert.equal(a2.reminders().length, 1)
  const [c] = await a2.execute([{ tipo: "cancelar_lembretes" }])
  assert.equal(c.label, "Apaguei 1 lembrete(s).")
  assert.equal(a2.reminders().length, 0)
  a2.dispose()
})
