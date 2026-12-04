"use strict"
// Aureon Intelligence: assistente de voz e texto, sempre grátis.
//  - Cérebro (escolhido em Configurações): Ollama (no próprio PC, sem limite), Groq ou Google Gemini (nuvem, plano grátis
//    com chave pessoal). As chaves ficam cifradas pelo Windows (safeStorage) e nunca vão para as páginas.
//  - Ouvido: whisper.cpp (no PC, offline depois de baixar). Voz: Piper (voz neural pt-BR, no PC) ou a voz do Windows.
//  - Downloads só dos endereços fixos abaixo, conferidos por SHA-256 antes de usar.
const fs = require("node:fs")
const fsp = require("node:fs/promises")
const path = require("node:path")
const crypto = require("node:crypto")
const { spawn } = require("node:child_process")

const OLLAMA = "http://127.0.0.1:11434"
const CLOUD = {
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", name: "Groq" },
  gemini: { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", name: "Google Gemini" },
}
const MODELS = {
  groq: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
  gemini: ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
  ollama: ["gemma3:4b", "llama3.2:3b", "qwen2.5:7b"],
}

/** o que cada componente baixa (endereço fixo + SHA-256 + tamanho) */
const PARTS = {
  voice: [
    { url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip", file: "piper.zip", sha: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea", size: 22477236, unzip: "piper" },
    { url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx", file: "pt_BR-faber-medium.onnx", sha: "75e913eb463db0b6ac7ddf68d3e4c9ac19ace36dc3b710a81039b448352b8ffc", size: 63221984 },
    { url: "https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json", file: "pt_BR-faber-medium.onnx.json", sha: "6b6801319e5a70aa4d75c63343515f55d1cd671ecd1ac511586bc16216812261", size: 6257 },
  ],
  hearing: [
    { url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.2/whisper-bin-x64.zip", file: "whisper.zip", sha: "b1514ebc099765e39fa37eb780b92a140a94c86bb0b3b3d98226b38825979732", size: 3832432, unzip: "whisper" },
    { url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin", file: "ggml-base.bin", sha: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", size: 147951465 },
  ],
}

const SYSTEM_PROMPT = (now, name) =>
  `Você é a Aureon, a assistente do Aureon Hub no Windows. Responda sempre em português do Brasil, de forma natural, ` +
  `curta e direta (até 3 frases), a não ser que peçam detalhes ou uma lista. Sua resposta pode ser lida em voz alta: ` +
  `evite markdown, tabelas e emojis. Se não souber algo atual, diga que não tem acesso à internet em tempo real. ` +
  `Agora é ${now}.` + (name ? ` A pessoa com quem você fala prefere ser chamada de ${name}; use o nome de vez em quando, com naturalidade.` : "")

function createAssistant({ dir, safeStorage, platform = process.platform, fetchImpl = globalThis.fetch, broadcast = () => {}, getSettings = () => ({}), urls = {} }) {
  const ollamaUrl = urls.ollama || OLLAMA
  const cloudUrl = (p) => urls[p] || CLOUD[p].url
  const tools = path.join(dir, "tools")
  const keysFile = path.join(dir, "keys.json")
  let busy = null // download em andamento
  let chatAbort = null

  // ── chaves (cifradas pelo Windows) ──
  function readKeys() { try { return JSON.parse(fs.readFileSync(keysFile, "utf8")) } catch { return {} } }
  function getKey(provider) {
    const enc = readKeys()[provider]
    if (!enc) return ""
    try { return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(enc, "base64")) : "" } catch { return "" }
  }
  function setKey(provider, key) {
    if (!CLOUD[provider]) throw new Error("Provedor desconhecido")
    const k = String(key || "").trim()
    if (k.length > 300 || /\s/.test(k)) throw new Error("Chave inválida")
    const all = readKeys()
    if (!k) delete all[provider]
    else {
      if (!safeStorage.isEncryptionAvailable()) throw new Error("O Windows não liberou a proteção de chaves; tente reiniciar o app.")
      all[provider] = safeStorage.encryptString(k).toString("base64")
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(keysFile, JSON.stringify(all), { mode: 0o600 })
    return true
  }

  // ── componentes baixados ──
  const piperExe = () => path.join(tools, "piper", "piper", platform === "win32" ? "piper.exe" : "piper")
  const voiceModel = () => path.join(tools, "pt_BR-faber-medium.onnx")
  const whisperExe = () => path.join(tools, "whisper", "Release", platform === "win32" ? "whisper-cli.exe" : "whisper-cli")
  const whisperModel = () => path.join(tools, "ggml-base.bin")
  const has = (p) => { try { return fs.statSync(p).size > 0 } catch { return false } }
  const installed = (what) => what === "voice" ? has(piperExe()) && has(voiceModel()) : has(whisperExe()) && has(whisperModel())

  async function download(part, onProgress) {
    const dest = path.join(tools, part.file)
    if (has(dest) && (await sha256(dest)) === part.sha) return dest
    const res = await fetchImpl(part.url, { redirect: "follow" })
    if (!res.ok || !res.body) throw new Error(`Download falhou (${res.status})`)
    const tmp = dest + ".part"
    const hash = crypto.createHash("sha256")
    const out = fs.createWriteStream(tmp)
    let got = 0
    try {
      for await (const chunk of res.body) {
        const b = Buffer.from(chunk)
        got += b.length
        if (got > part.size * 1.05 + 1024) throw new Error("Arquivo maior que o esperado")
        hash.update(b)
        if (!out.write(b)) await new Promise((r) => out.once("drain", r))
        onProgress(got)
      }
      await new Promise((r, j) => out.end((e) => (e ? j(e) : r())))
    } catch (e) { out.destroy(); await fsp.rm(tmp, { force: true }); throw e }
    if (hash.digest("hex") !== part.sha) { await fsp.rm(tmp, { force: true }); throw new Error("Arquivo baixado não confere (SHA-256). Nada foi instalado.") }
    await fsp.rename(tmp, dest)
    return dest
  }

  function unzip(zip, into) {
    return new Promise((resolve, reject) => {
      const args = platform === "win32"
        ? ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${into.replace(/'/g, "''")}' -Force`]
        : ["-o", "-q", zip, "-d", into]
      const p = spawn(platform === "win32" ? "powershell.exe" : "unzip", args, { windowsHide: true })
      p.on("error", reject)
      p.on("close", (c) => (c === 0 ? resolve() : reject(new Error("Não foi possível extrair " + path.basename(zip)))))
    })
  }

  async function install(what) {
    const parts = PARTS[what]
    if (!parts) throw new Error("Componente desconhecido")
    if (busy) throw new Error("Já tem um download em andamento")
    busy = what
    const total = parts.reduce((a, p) => a + p.size, 0)
    let done = 0
    try {
      await fsp.mkdir(tools, { recursive: true })
      for (const part of parts) {
        const file = await download(part, (got) => broadcast("assistant:progress", { what, got: done + got, total }))
        done += part.size
        if (part.unzip) await unzip(file, path.join(tools, part.unzip))
      }
      broadcast("assistant:progress", { what, got: total, total, done: true })
      return status()
    } catch (e) {
      broadcast("assistant:progress", { what, error: String(e.message || e) })
      throw e
    } finally { busy = null }
  }

  // ── Ollama (no próprio PC) ──
  async function ollamaInfo() {
    try {
      const r = await fetchImpl(ollamaUrl + "/api/tags", { signal: AbortSignal.timeout(1500) })
      if (!r.ok) return { running: false, models: [] }
      const j = await r.json()
      return { running: true, models: (j.models || []).map((m) => m.name) }
    } catch { return { running: false, models: [] } }
  }

  async function ollamaPull(model) {
    if (!/^[a-z0-9._:-]{2,60}$/i.test(model)) throw new Error("Modelo inválido")
    if (busy) throw new Error("Já tem um download em andamento")
    busy = "ollama"
    try {
      const r = await fetchImpl(ollamaUrl + "/api/pull", { method: "POST", body: JSON.stringify({ model, stream: true }) })
      if (!r.ok || !r.body) throw new Error("O Ollama não respondeu. Ele está instalado e aberto?")
      for await (const line of lines(r.body)) {
        let j; try { j = JSON.parse(line) } catch { continue }
        if (j.error) throw new Error(j.error)
        broadcast("assistant:progress", { what: "ollama", got: j.completed || 0, total: j.total || 0, phase: j.status || "" })
      }
      broadcast("assistant:progress", { what: "ollama", done: true })
      return true
    } catch (e) {
      broadcast("assistant:progress", { what: "ollama", error: String(e.message || e) })
      throw e
    } finally { busy = null }
  }

  async function status() {
    return {
      voice: installed("voice"), hearing: installed("hearing"), busy,
      ollama: await ollamaInfo(),
      keys: { groq: !!getKey("groq"), gemini: !!getKey("gemini") },
      models: MODELS, platform,
    }
  }

  // ── conversa ──
  async function chat(history, onDelta) {
    const s = getSettings()
    const provider = s.provider || "ollama"
    const now = new Date().toLocaleString("pt-BR", { dateStyle: "full", timeStyle: "short" })
    const name = String(s.userName || "").replace(/[^\p{L}\p{N} '-]/gu, "").slice(0, 40).trim()
    const msgs = [{ role: "system", content: SYSTEM_PROMPT(now, name) }, ...sanitizeHistory(history)]
    chatAbort?.abort()
    const ctl = new AbortController()
    chatAbort = ctl
    let text = ""
    // sem nada da IA por muito tempo: para e explica (em vez de ficar esperando para sempre)
    let timedOut = false
    let timer = null
    const arm = (ms) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ctl.abort() }, ms) }
    arm(provider === "ollama" ? 120000 : 45000)
    const push = (d) => { arm(30000); if (d) { text += d; onDelta(d) } }
    try {
      if (provider === "ollama") {
        const model = s.ollamaModel || MODELS.ollama[0]
        let r
        try { r = await fetchImpl(ollamaUrl + "/api/chat", { method: "POST", signal: ctl.signal, body: JSON.stringify({ model, messages: msgs, stream: true }) }) }
        catch (e) { if (ctl.signal.aborted) throw e; throw new Error("O Ollama não está aberto. Instale/abra o Ollama ou escolha Groq/Gemini em Aureon Intelligence.") }
        if (r.status === 404) throw new Error(`O modelo ${model} não está baixado. Baixe em Aureon Intelligence.`)
        if (!r.ok || !r.body) throw new Error(`O Ollama respondeu com erro (${r.status}).`)
        for await (const line of lines(r.body)) {
          let j; try { j = JSON.parse(line) } catch { continue }
          if (j.error) throw new Error("Ollama: " + j.error)
          push(j.message?.content || "")
        }
      } else {
        const cfg = CLOUD[provider]
        if (!cfg) throw new Error("Escolha uma IA em Aureon Intelligence.")
        const key = getKey(provider)
        if (!key) throw new Error(`Falta a chave grátis do ${cfg.name}. Cole em Aureon Intelligence.`)
        const model = (provider === "groq" ? s.groqModel : s.geminiModel) || MODELS[provider][0]
        const r = await fetchImpl(cloudUrl(provider), {
          method: "POST", signal: ctl.signal,
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify({ model, messages: msgs, stream: true, temperature: 0.6 }),
        })
        if (r.status === 401 || r.status === 403) throw new Error(`A chave do ${cfg.name} foi recusada. Confira em Aureon Intelligence.`)
        if (r.status === 429) throw new Error(`O limite grátis do ${cfg.name} acabou por agora. Tente daqui a pouco ou troque de IA.`)
        if (!r.ok || !r.body) {
          let detail = ""
          try { const j = await r.json(); detail = j?.error?.message || j?.[0]?.error?.message || "" } catch { /* sem detalhe */ }
          throw new Error(`${cfg.name} respondeu com erro (${r.status})${detail ? ": " + String(detail).slice(0, 160) : ""}.`)
        }
        for await (const line of lines(r.body)) {
          if (!line.startsWith("data:")) continue
          const data = line.slice(5).trim()
          if (data === "[DONE]") break
          let j; try { j = JSON.parse(data) } catch { continue }
          if (j.error) throw new Error(`${cfg.name}: ${String(j.error.message || j.error).slice(0, 160)}`)
          push(j.choices?.[0]?.delta?.content || "")
        }
      }
      if (!text.trim()) throw new Error("A IA respondeu vazio. Tente de novo ou troque de modelo.")
      return text
    } catch (e) {
      if (timedOut) throw new Error(provider === "ollama" ? "O Ollama demorou demais para responder. O modelo pode ser pesado para este PC: tente um mais leve (llama3.2:3b)." : "A IA demorou demais para responder. Confira a internet e tente de novo.")
      throw e
    } finally { clearTimeout(timer); if (chatAbort === ctl) chatAbort = null }
  }
  function stop() { chatAbort?.abort(); chatAbort = null }

  // ── voz ──
  async function speak(text) {
    const s = getSettings()
    const t = cleanForSpeech(text)
    if (!t) return null
    const wav = path.join(dir, "fala.wav")
    await fsp.mkdir(dir, { recursive: true })
    if (s.voice === "piper" && installed("voice")) {
      await run(piperExe(), ["--model", voiceModel(), "--output_file", wav, "--length_scale", String(s.voiceSpeed || 1)], t, 60000)
    } else if (platform === "win32") {
      // voz do Windows (System.Speech): usa uma voz em português, se houver
      const ps = "Add-Type -AssemblyName System.Speech;$s=New-Object System.Speech.Synthesis.SpeechSynthesizer;" +
        "$v=$s.GetInstalledVoices()|?{$_.VoiceInfo.Culture.Name -like 'pt*'}|select -First 1;if($v){$s.SelectVoice($v.VoiceInfo.Name)};" +
        `$s.SetOutputToWaveFile('${wav.replace(/'/g, "''")}');$s.Speak([Console]::In.ReadToEnd());$s.Dispose()`
      await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], t, 60000)
    } else return null
    const buf = await fsp.readFile(wav)
    return "data:audio/wav;base64," + buf.toString("base64")
  }

  // ── ouvido ──
  async function transcribe(wavBase64) {
    if (!installed("hearing")) throw new Error("Baixe o reconhecimento de voz em Aureon Intelligence.")
    const buf = Buffer.from(String(wavBase64 || ""), "base64")
    if (buf.length < 44 || buf.length > 8 * 1024 * 1024 || buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("Áudio inválido")
    const wav = path.join(dir, "ouvido.wav")
    await fsp.writeFile(wav, buf)
    const out = await run(whisperExe(), ["-m", whisperModel(), "-l", "pt", "-nt", "-np", "-t", "4", "-f", wav], "", 60000)
    return out.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim()
  }

  return { status, setKey, install, ollamaPull, chat, stop, speak, transcribe, MODELS }
}

/** só mensagens de usuário/assistente, texto curto, últimas 16 */
function sanitizeHistory(h) {
  return (Array.isArray(h) ? h : []).slice(-16)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
}

/** tira markdown e símbolos que a voz leria em voz alta */
function cleanForSpeech(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_#`>|~]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1500)
}

async function* lines(body) {
  let buf = ""
  for await (const chunk of body) {
    buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8")
    let i
    while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) yield l }
  }
  if (buf.trim()) yield buf.trim()
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256")
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")))
  })
}

function run(exe, args, stdin, timeout) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true })
    let out = "", err = ""
    const t = setTimeout(() => { p.kill(); reject(new Error("Demorou demais")) }, timeout)
    p.stdout.on("data", (d) => { out += d })
    p.stderr.on("data", (d) => { err += d })
    p.on("error", (e) => { clearTimeout(t); reject(e) })
    p.on("close", (c) => { clearTimeout(t); c === 0 ? resolve(out) : reject(new Error((err.trim().split("\n").pop() || "falhou").slice(0, 200))) })
    if (stdin) p.stdin.end(stdin, "utf8"); else p.stdin.end()
  })
}

module.exports = { createAssistant, cleanForSpeech, sanitizeHistory, lines, PARTS, MODELS, SYSTEM_PROMPT }
