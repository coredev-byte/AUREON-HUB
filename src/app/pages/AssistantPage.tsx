// Configurações da Aureon Intelligence: qual IA (grátis) responde, voz, reconhecimento de fala e atalho.
import { useCallback, useEffect, useRef, useState } from "react"
import { Download, ExternalLink, KeyRound, Mic, Play, Sparkles, Volume2 } from "lucide-react"
import { invoke, on } from "@/shared/bridge"
import { patch, useSection } from "@/shared/state"
import { PageHead, Section, Segmented, Select, Setting, Slider, Switch } from "@/shared/ui"
import type { AssistantSettings } from "@/shared/types"

interface Status {
  voice: boolean; hearing: boolean; busy: string | null
  ollama: { running: boolean; models: string[] }
  keys: { groq: boolean; gemini: boolean }
  models: { groq: string[]; gemini: string[]; ollama: string[] }
}
interface Progress { what: string; got?: number; total?: number; phase?: string; done?: boolean; error?: string }

const MB = (n: number) => (n / 1048576).toFixed(0) + " MB"
const clean = (e: unknown) => String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")
const OLLAMA_HINT: Record<string, string> = { "gemma3:4b": "recomendado · 3,3 GB", "llama3.2:3b": "mais leve · 2 GB", "qwen2.5:7b": "melhor, pede PC forte · 4,7 GB" }

function Bar({ p }: { p?: Progress }) {
  if (!p || p.done || p.error || !p.total) return null
  const pct = Math.min(100, ((p.got ?? 0) / p.total) * 100)
  return (
    <div className="small muted" style={{ marginTop: 6 }}>
      <div style={{ height: 4, borderRadius: 2, background: "var(--s2)", overflow: "hidden", width: 260 }}>
        <div style={{ height: "100%", width: pct + "%", background: "var(--accent)", transition: "width 200ms" }} />
      </div>
      {MB(p.got ?? 0)} de {MB(p.total)}{p.phase ? " · " + p.phase : ""}
    </div>
  )
}

function KeyField({ provider, has, onSaved }: { provider: "groq" | "gemini"; has: boolean; onSaved: () => void }) {
  const [val, setVal] = useState("")
  const [msg, setMsg] = useState("")
  const save = async (v: string) => {
    try { await invoke("assistant:setKey", provider, v); setVal(""); setMsg(v ? "Chave salva (cifrada pelo Windows)." : "Chave apagada."); onSaved() }
    catch (e) { setMsg(clean(e)) }
  }
  return (
    <div className="col" style={{ gap: 6, alignItems: "flex-end" }}>
      <div className="row" style={{ gap: 6 }}>
        <input className="field" type="password" style={{ width: 240 }} value={val} onChange={(e) => setVal(e.target.value)}
          placeholder={has ? "•••••••• (salva)" : "Cole a chave grátis aqui"} aria-label={`Chave do ${provider === "groq" ? "Groq" : "Gemini"}`} />
        <button type="button" className="btn btn-sm" disabled={!val.trim()} onClick={() => void save(val.trim())}><KeyRound size={13} />Salvar</button>
        {has && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void save("")}>Apagar</button>}
      </div>
      {msg && <span className="tiny muted">{msg}</span>}
    </div>
  )
}

export default function AssistantPage() {
  const a = useSection("assistant")
  const [st, setSt] = useState<Status | null>(null)
  const [prog, setProg] = useState<Record<string, Progress>>({})
  const [err, setErr] = useState("")
  const [testing, setTesting] = useState(false)
  const [aiTest, setAiTest] = useState<{ ok: boolean; text: string } | null>(null)
  const [aiTesting, setAiTesting] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const refresh = useCallback(() => { void invoke("assistant:status").then(setSt).catch(() => {}) }, [])
  useEffect(() => { refresh(); const t = setInterval(refresh, 5000); return () => clearInterval(t) }, [refresh])
  useEffect(() => on("assistant:progress", (p: Progress) => {
    setProg((o) => ({ ...o, [p.what]: p }))
    if (p.done || p.error) refresh()
    if (p.error) setErr(p.error)
  }), [refresh])
  if (!a) return <div />
  const set = (v: Partial<AssistantSettings>) => void patch("assistant", v)
  const run = (fn: () => Promise<unknown>) => { setErr(""); void fn().then(refresh).catch((e) => setErr(clean(e))) }

  const testVoice = async () => {
    setTesting(true); setErr("")
    try {
      const url: string | null = await invoke("assistant:speak", "Oi! Eu sou a Aureon. Pode falar comigo quando quiser.")
      if (url) { audio.current?.pause(); audio.current = new Audio(url); await audio.current.play() }
    } catch (e) { setErr(clean(e)) } finally { setTesting(false) }
  }

  const testAi = async () => {
    setAiTesting(true); setAiTest(null)
    try { const t: string = await invoke("assistant:test"); setAiTest({ ok: true, text: t.trim() }) }
    catch (e) { setAiTest({ ok: false, text: clean(e) }) }
    finally { setAiTesting(false) }
  }

  const ollamaModels = st?.models.ollama ?? ["gemma3:4b", "llama3.2:3b", "qwen2.5:7b"]
  const pulled = (m: string) => !!st?.ollama.models.some((x) => x === m || x === m + ":latest" || x.split(":")[0] === m && m.indexOf(":") < 0)
  const shortcut = a.shortcut.replace("CommandOrControl", "Ctrl").split("+").join(" + ")
  return (
    <div className="page">
      <PageHead title="Aureon Intelligence" desc="Uma assistente que conversa com você por texto ou voz, sempre de graça. Abre por cima de tudo com um atalho e um brilho nas bordas da tela."
        actions={<button type="button" className="btn btn-primary" onClick={() => void invoke("assistant:open", {})}><Sparkles size={14} />Abrir agora</button>} />
      {err && <div className="callout callout-warn" role="alert" style={{ marginBottom: 12 }}>{err}</div>}

      <Section title="Geral">
        <Setting title="Ligada"><Switch label="Aureon Intelligence ligada" checked={a.enabled} onChange={(v) => set({ enabled: v })} /></Setting>
        <Setting title="Atalho" desc={<>Abre e fecha: <span className="kbd">{shortcut}</span>. Não substitui nenhum atalho do Windows.</>}>
          <Select label="Atalho" value={a.shortcut} onChange={(v) => set({ shortcut: v })} width={220} options={[
            { value: "CommandOrControl+Alt+A", label: "Ctrl + Alt + A" },
            { value: "CommandOrControl+Space", label: "Ctrl + Espaço" },
            { value: "CommandOrControl+Shift+Space", label: "Ctrl + Shift + Espaço" },
            { value: "Alt+Space", label: "Alt + Espaço" },
            { value: "CommandOrControl+Alt+I", label: "Ctrl + Alt + I" },
          ]} />
        </Setting>
        <Setting title="Como ela te chama" desc={a.userName ? "Ela usa esse nome nas conversas." : "Na primeira vez que abrir, ela pergunta em voz."}>
          <div className="row" style={{ gap: 6 }}>
            <input className="field" style={{ width: 200 }} defaultValue={a.userName} key={a.userName} placeholder="Seu nome" aria-label="Seu nome"
              onBlur={(e) => set({ userName: e.target.value.trim().slice(0, 40) })} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur() }} />
            {a.userName && <button type="button" className="btn btn-ghost btn-sm" title="Ela pergunta de novo na próxima vez" onClick={() => set({ userName: "" })}>Perguntar de novo</button>}
          </div>
        </Setting>
        <Setting title="Ao abrir" desc={a.openMode === "greet" ? "Ela se apresenta em voz e já começa a ouvir." : a.openMode === "listen" ? "Ela já começa a ouvir, sem falar nada antes." : "Só a caixinha: você digita ou clica no microfone."}>
          <Segmented label="Ao abrir" value={a.openMode} onChange={(v) => set({ openMode: v })} options={[{ value: "greet", label: "Cumprimentar e ouvir" }, { value: "listen", label: "Só ouvir" }, { value: "quiet", label: "Só a caixinha" }]} />
        </Setting>
        <Setting title="Sons" desc="Um toque curto ao abrir e quando ela termina de ouvir."><Switch label="Sons da Aureon" checked={a.sounds} onChange={(v) => set({ sounds: v })} /></Setting>
        <Setting title="Ações" desc="Ela pode abrir programas do Iniciar e sites (só https), pesquisar na web, tocar/pausar/pular a música, mudar o volume e criar lembretes no notch. Nada além disso: nenhum comando de terminal, nenhum arquivo.">
          <Switch label="Aureon pode fazer coisas no PC" checked={a.actions} onChange={(v) => set({ actions: v })} />
        </Setting>
      </Section>

      <Section title="Cérebro (a IA que responde)" desc="Todas as opções são grátis. No PC: sem limite e nada sai do computador. Na nuvem: mais rápido e mais esperto, com um limite diário grátis.">
        <Setting title="Quem responde">
          <Segmented label="IA" value={a.provider} onChange={(v) => { set({ provider: v }); setAiTest(null) }} options={[
            { value: "ollama", label: "No PC (Ollama)" }, { value: "groq", label: "Groq" }, { value: "gemini", label: "Gemini" },
          ]} />
        </Setting>
        <Setting title="Testar a IA" desc={aiTest ? <span style={{ color: aiTest.ok ? "var(--ok)" : "var(--bad)" }}>{aiTest.ok ? "Respondeu: " : "Não funcionou: "}{aiTest.text}</span> : "Manda uma pergunta curta para a IA escolhida e mostra a resposta ou o erro exato."}>
          <button type="button" className="btn btn-sm" disabled={aiTesting} onClick={() => void testAi()}>{aiTesting ? "Testando…" : <><Play size={13} />Testar</>}</button>
        </Setting>
        {a.provider === "ollama" && <>
          <Setting title="Ollama" desc={st?.ollama.running ? `Aberto · ${st.ollama.models.length} modelo(s) baixado(s).` : "Não encontrado. Instale (grátis) e deixe aberto; ele fica perto do relógio do Windows."}>
            {!st?.ollama.running && <button type="button" className="btn btn-sm" onClick={() => void invoke("app:external", "https://ollama.com/download/windows")}><ExternalLink size={13} />Baixar o Ollama</button>}
          </Setting>
          <Setting title="Modelo" desc={(OLLAMA_HINT[a.ollamaModel] ?? "") + (pulled(a.ollamaModel) ? " · baixado" : " · ainda não baixado")}>
            <div className="col" style={{ alignItems: "flex-end", gap: 4 }}>
              <div className="row" style={{ gap: 6 }}>
                <Select label="Modelo do Ollama" value={a.ollamaModel} onChange={(v) => set({ ollamaModel: v })} width={200}
                  options={ollamaModels.map((m) => ({ value: m, label: m, hint: OLLAMA_HINT[m] }))} />
                {!pulled(a.ollamaModel) && <button type="button" className="btn btn-sm" disabled={!st?.ollama.running || !!st?.busy} onClick={() => run(() => invoke("assistant:pull", a.ollamaModel))}><Download size={13} />Baixar</button>}
              </div>
              <Bar p={prog.ollama} />
            </div>
          </Setting>
        </>}
        {a.provider === "groq" && <>
          <Setting title="Chave grátis do Groq" desc={<>Crie uma conta grátis e gere a chave em <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com/keys</a>. Fica guardada cifrada no seu PC.</>}>
            <KeyField provider="groq" has={!!st?.keys.groq} onSaved={refresh} />
          </Setting>
          <Setting title="Modelo">
            <Select label="Modelo do Groq" value={a.groqModel} onChange={(v) => set({ groqModel: v })} width={240}
              options={(st?.models.groq ?? [a.groqModel]).map((m) => ({ value: m, label: m, hint: m.includes("70b") ? "mais esperto" : "mais rápido" }))} />
          </Setting>
        </>}
        {a.provider === "gemini" && <>
          <Setting title="Chave grátis do Gemini" desc={<>Gere a chave grátis em <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a> (conta Google). Fica guardada cifrada no seu PC.</>}>
            <KeyField provider="gemini" has={!!st?.keys.gemini} onSaved={refresh} />
          </Setting>
          <Setting title="Modelo">
            <Select label="Modelo do Gemini" value={a.geminiModel} onChange={(v) => set({ geminiModel: v })} width={240}
              options={(st?.models.gemini ?? [a.geminiModel]).map((m) => ({ value: m, label: m, hint: m.includes("lite") ? "mais rápido" : "recomendado" }))} />
          </Setting>
        </>}
      </Section>

      <Section title="Voz" desc="Piper: voz neural em português do Brasil, natural, roda no seu PC (baixa ~80 MB uma vez). A voz do Windows é a reserva, sem baixar nada.">
        <Setting title="Voz da Aureon">
          <Segmented label="Voz" value={a.voice} onChange={(v) => set({ voice: v })} options={[{ value: "piper", label: "Natural (Piper)" }, { value: "windows", label: "Do Windows" }, { value: "off", label: "Sem voz" }]} />
        </Setting>
        {a.voice === "piper" && (
          <Setting title="Voz natural" desc={st?.voice ? "Instalada." : "Ainda não baixada: até lá, a voz do Windows é usada."}>
            <div className="col" style={{ alignItems: "flex-end", gap: 4 }}>
              {!st?.voice && <button type="button" className="btn btn-sm" disabled={!!st?.busy} onClick={() => run(() => invoke("assistant:install", "voice"))}><Download size={13} />Baixar voz (80 MB)</button>}
              <Bar p={prog.voice} />
            </div>
          </Setting>
        )}
        {a.voice !== "off" && <>
          <Setting title="Falar a resposta">
            <Segmented label="Quando falar" value={a.speakReplies} onChange={(v) => set({ speakReplies: v })} options={[{ value: "voice", label: "Se perguntei falando" }, { value: "always", label: "Sempre" }, { value: "never", label: "Nunca" }]} />
          </Setting>
          {a.voice === "piper" && <Setting title="Velocidade da fala"><Slider label="Velocidade da fala" min={0.7} max={1.4} step={0.05} value={a.voiceSpeed} onChange={(v) => set({ voiceSpeed: v })} format={(v) => v.toFixed(2) + "×"} /></Setting>}
          <Setting title="Ouvir um exemplo"><button type="button" className="btn btn-sm" disabled={testing} onClick={() => void testVoice()}>{testing ? <Volume2 size={13} /> : <Play size={13} />}{testing ? "Gerando…" : "Testar voz"}</button></Setting>
        </>}
      </Section>

      <Section title="Ouvir você (reconhecimento de fala)" desc="Whisper rodando no seu PC: entende português bem, funciona sem internet depois de baixar (~150 MB uma vez). Sem ele, dá para digitar.">
        <Setting title="Reconhecimento de fala" desc={st?.hearing ? "Instalado: clique no microfone ou abra já ouvindo." : "Ainda não baixado."}>
          <div className="col" style={{ alignItems: "flex-end", gap: 4 }}>
            {st?.hearing ? <span className="badge"><Mic size={12} /> Pronto</span>
              : <button type="button" className="btn btn-sm" disabled={!!st?.busy} onClick={() => run(() => invoke("assistant:install", "hearing"))}><Download size={13} />Baixar (150 MB)</button>}
            <Bar p={prog.hearing} />
          </div>
        </Setting>
      </Section>

      <p className="tiny muted" style={{ margin: "8px 4px" }}>
        Os arquivos de voz e de reconhecimento vêm dos projetos oficiais (Piper e whisper.cpp) e são conferidos por SHA-256 antes de serem usados.
        Na nuvem (Groq/Gemini), o que você pergunta vai para o serviço escolhido; no Ollama, nada sai do seu PC.
      </p>
    </div>
  )
}
