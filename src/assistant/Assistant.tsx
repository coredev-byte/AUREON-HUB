// Aureon Intelligence: brilho nas bordas da tela + caixinha de conversa (digitar ou falar).
// Fala: microfone → whisper.cpp (no PC) → texto. Resposta: a IA escolhida (Ollama, Groq ou Gemini) chega aos pedaços e,
// frase por frase, vira voz (Piper ou a do Windows) enquanto o resto ainda está chegando.
import { useCallback, useEffect, useRef, useState } from "react"
import { Check, Mic, Plus, Send, Square, X } from "lucide-react"
import { invoke, on } from "@/shared/bridge"
import { patch, useSection } from "@/shared/state"
import { useTheme } from "@/shared/theme"
import { record, type Recording } from "./recorder"
import { extractName } from "./name.ts"
import { followLevel, playDone, playOpen } from "./sounds"

type Phase = "idle" | "listening" | "transcribing" | "thinking" | "speaking"
interface Msg { role: "user" | "assistant"; content: string }
interface Done { ok: boolean; label: string }

const PROVIDER = { ollama: "Ollama · no PC", groq: "Groq", gemini: "Gemini" } as const
const STATUS: Record<Phase, string> = { idle: "", listening: "Ouvindo…", transcribing: "Entendendo…", thinking: "Pensando…", speaking: "Falando…" }

/** tira do texto as frases já completas (para falar enquanto o resto chega) */
function takeSentences(buf: string, final: boolean): [string[], string] {
  const out: string[] = []
  let rest = buf
  const re = /^([\s\S]*?[.!?…:;\n])(\s+|$)/
  for (;;) {
    const m = re.exec(rest)
    if (!m || (m[1].trim().length < 2 && !final)) break
    if (m[1].trim()) out.push(m[1].trim())
    rest = rest.slice(m[0].length)
    if (!m[2] && !final) break
  }
  if (final && rest.trim()) { out.push(rest.trim()); rest = "" }
  return [out, rest]
}

export function AssistantApp() {
  const settings = useSection("settings")
  const cfg = useSection("assistant")
  useTheme(settings)
  const [shown, setShown] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [phase, setPhase] = useState<Phase>("idle")
  const [text, setText] = useState("")
  const [history, setHistory] = useState<Msg[]>([])
  const [answer, setAnswer] = useState("")
  const [done, setDone] = useState<Done[]>([])
  const [question, setQuestion] = useState("")
  const [error, setError] = useState("")
  const [level, setLevel] = useState(0)
  const [hearing, setHearing] = useState(true)
  const input = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const rec = useRef<Recording | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const runId = useRef(0)
  const historyRef = useRef(history)
  historyRef.current = history
  const naming = useRef(false)
  const [slow, setSlow] = useState(false)
  const name = cfg?.userName ?? ""

  const stopAll = useCallback(() => {
    runId.current++
    rec.current?.cancel(); rec.current = null
    audio.current?.pause(); audio.current = null
    queue.current = Promise.resolve()
    void invoke("assistant:stop").catch(() => {})
    setLevel(0)
  }, [])

  const close = useCallback(() => {
    if (leaving) return
    stopAll()
    setLeaving(true)
    setTimeout(() => { setShown(false); setLeaving(false); setPhase("idle"); void invoke("assistant:interactive", false); void invoke("assistant:hide") }, 180)
  }, [leaving, stopAll])

  /** fala uma frase (na fila, uma depois da outra) */
  const voiceCache = useRef(new Map<string, string>())
  const voiceWarned = useRef(false)
  /** áudio de uma frase (frases repetidas, como os cumprimentos, ficam guardadas e saem na hora) */
  const synth = useCallback(async (sentence: string): Promise<string | null> => {
    const hit = voiceCache.current.get(sentence)
    if (hit) return hit
    try {
      const url: string | null = await invoke("assistant:speak", sentence)
      if (url && sentence.length < 80) voiceCache.current.set(sentence, url)
      return url
    } catch (e) {
      // a voz falhou: avisa uma vez (antes ficava muda sem dizer nada)
      if (!voiceWarned.current) { voiceWarned.current = true; setError("A voz falhou: " + String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "")) }
      return null
    }
  }, [])
  const say = useCallback((sentence: string, id: number) => {
    // a próxima frase já é gerada enquanto a anterior toca (sem pausa entre elas)
    const ready = synth(sentence)
    queue.current = queue.current.then(async () => {
      if (id !== runId.current) return
      const url = await ready
      if (!url || id !== runId.current) return
      setPhase("speaking")
      await new Promise<void>((resolve) => {
        const a = new Audio(url)
        audio.current = a
        const stopLevel = followLevel(a, setLevel)
        const end = () => { stopLevel(); resolve() }
        a.onended = end; a.onerror = end
        void a.play().catch(end)
      })
    })
  }, [synth])

  const ask = useCallback(async (q: string, spoken: boolean) => {
    const question = q.trim()
    if (!question) return
    if (naming.current) {
      // resposta para "como você quer que eu te chame?"
      const n = extractName(question)
      const id = ++runId.current
      setText(""); setQuestion(question); setError("")
      if (!n) { setAnswer("Não peguei o nome. Pode repetir só o nome?"); return }
      naming.current = false
      void patch("assistant", { userName: n })
      const reply = `Prazer, ${n}! Pode me perguntar o que quiser.`
      setAnswer(reply)
      if (cfg?.voice !== "off") { say(reply, id); await queue.current; if (id === runId.current) setPhase("idle") }
      return
    }
    const id = ++runId.current
    setError(""); setQuestion(question); setAnswer(""); setText(""); setDone([])
    setPhase("thinking")
    setSlow(false)
    const slowTimer = setTimeout(() => { if (id === runId.current) setSlow(true) }, 4000)
    const msgs: Msg[] = [...historyRef.current, { role: "user", content: question }]
    const speak = cfg?.voice !== "off" && (cfg?.speakReplies === "always" || (cfg?.speakReplies === "voice" && spoken))
    let full = "", pending = ""
    const off = on("assistant:delta", (d: string) => {
      if (id !== runId.current) return
      full += d
      setAnswer(full)
      setSlow(false)
      if (speak) { pending += d; const [done, rest] = takeSentences(pending, false); pending = rest; done.forEach((s) => say(s, id)) }
    })
    try {
      const r: { text: string; actions: Done[] } = await invoke("assistant:ask", msgs)
      if (id !== runId.current) return
      const streamed = full
      full = r?.text || full
      setAnswer(full)
      const acts = Array.isArray(r?.actions) ? r.actions : []
      setDone(acts)
      // a conversa guarda o que foi feito, para ela não repetir nem fingir que fez
      const note = acts.length ? "\n(" + acts.map((a) => (a.ok ? "feito: " : "falhou: ") + a.label).join("; ") + ")" : ""
      setHistory([...msgs, { role: "assistant", content: full + note }])
      if (speak) {
        // sem texto falado ainda (só ação): fala o resultado; e se a ação falhou, avisa em voz
        const tail = streamed.trim() ? pending : full
        const [rest] = takeSentences(tail, true); rest.forEach((s) => say(s, id))
        const failed = acts.filter((a) => !a.ok)
        if (failed.length && streamed.trim()) say(failed.map((a) => a.label).join(" "), id)
      }
      await queue.current
      if (id === runId.current) setPhase("idle")
    } catch (e) {
      if (id !== runId.current) return
      setError(String((e as Error)?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""))
      setPhase("idle")
    } finally { off(); clearTimeout(slowTimer); setSlow(false) }
  }, [cfg?.voice, cfg?.speakReplies, say])

  const listenRef = useRef<() => Promise<void>>(async () => {})
  const listen = useCallback(async () => {
    if (phase === "listening") { rec.current?.stop(); return }
    stopAll()
    const id = runId.current
    setError("")
    try {
      const st = await invoke("assistant:status")
      if (!st?.hearing) { setHearing(false); setError("Para falar, baixe o reconhecimento de voz em Aureon Intelligence. Por enquanto, digite."); return }
      setPhase("listening")
      const r = await record(setLevel)
      rec.current = r
      const wav = await r.done
      rec.current = null
      if (id !== runId.current) return
      if (!wav) { setPhase("idle"); setError("Não ouvi nada. Tente de novo ou digite."); return }
      if (cfg?.sounds !== false) playDone()
      setPhase("transcribing")
      const heard: string = await invoke("assistant:transcribe", wav)
      if (id !== runId.current) return
      if (!heard) { setPhase("idle"); setError("Não entendi. Tente de novo ou digite."); return }
      await ask(heard, true)
    } catch (e) {
      setPhase("idle")
      const msg = String((e as Error)?.message || e)
      setError(/Permission|NotAllowed|denied/i.test(msg) ? "O Windows não liberou o microfone. Veja em Configurações › Privacidade › Microfone." : msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""))
    }
  }, [phase, ask, stopAll, cfg?.sounds])
  listenRef.current = listen

  // abrir (atalho) e fechar (clicou fora)
  /** primeira vez: cumprimenta e pergunta, em voz, como a pessoa quer ser chamada (depois ouve a resposta) */
  const askName = useCallback(async () => {
    naming.current = true
    const id = ++runId.current
    const hello = "Oi! Eu sou a Aureon. Como você quer que eu te chame?"
    setQuestion(""); setAnswer(hello); setHistory([]); setDone([])
    if (cfg?.voice !== "off") { say(hello, id); await queue.current }
    if (id !== runId.current) return
    setPhase("idle")
    const st = await invoke("assistant:status").catch(() => null)
    if (st?.hearing && id === runId.current) void listenRef.current()
    else requestAnimationFrame(() => input.current?.focus())
  }, [cfg?.voice, say])

  /** apresentação ao abrir: cumprimenta pelo nome (em voz) e já fica ouvindo */
  const greet = useCallback(async () => {
    const id = ++runId.current
    const n = name.split(" ")[0]
    const options = [`Oi, ${n}! Em que posso ajudar?`, `Pode falar, ${n}.`, `Oi, ${n}! O que você precisa?`, `Tô aqui, ${n}. Pode falar.`]
    const hello = options[Math.floor(Math.random() * options.length)]
    setQuestion(""); setAnswer(hello); setError(""); setDone([])
    if (cfg?.voice !== "off") { say(hello, id); await queue.current }
    if (id !== runId.current) return
    setPhase("idle")
    const st = await invoke("assistant:status").catch(() => null)
    if (st?.hearing && id === runId.current) void listenRef.current()
    // deixa os outros cumprimentos prontos para a próxima vez (saem na hora)
    if (cfg?.voice !== "off") for (const o of options) if (!voiceCache.current.has(o)) void synth(o)
  }, [name, cfg?.voice, say, synth])

  const [openSeq, setOpenSeq] = useState(0)
  useEffect(() => on("assistant:open", (o: { listen?: boolean; text?: string }) => {
    setShown(true); setLeaving(false); setError(""); setOpenSeq((n) => n + 1)
    if (cfg?.sounds !== false) playOpen()
    requestAnimationFrame(() => input.current?.focus())
    if (o?.text) void ask(o.text, false)
    else if (!name) void askName()
    else if (o?.listen || cfg?.openMode === "listen") void listen()
    else if ((cfg?.openMode ?? "greet") === "greet") void greet()
  }), [ask, listen, askName, greet, name, cfg?.sounds, cfg?.openMode])
  useEffect(() => on("assistant:close", () => close()), [close])
  useEffect(() => { void invoke("assistant:status").then((s: { hearing: boolean }) => setHearing(!!s?.hearing)).catch(() => {}) }, [shown])

  // o mouse só é "pego" em cima da caixinha; no resto da tela ele atravessa
  useEffect(() => {
    let inside = false
    const move = (e: MouseEvent) => {
      const r = card.current?.getBoundingClientRect()
      const now = !!r && e.clientX >= r.left - 6 && e.clientX <= r.right + 6 && e.clientY >= r.top - 6 && e.clientY <= r.bottom + 6
      if (now !== inside) { inside = now; void invoke("assistant:interactive", now) }
    }
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close() }
    window.addEventListener("mousemove", move)
    window.addEventListener("keydown", key)
    return () => { window.removeEventListener("mousemove", move); window.removeEventListener("keydown", key) }
  }, [close])

  if (!shown || !cfg) return null
  const busy = phase === "thinking" || phase === "transcribing"
  // o brilho respira com a voz: a sua enquanto ouve, a dela enquanto fala
  const glow = phase === "listening" ? 0.5 + level * 0.5 : phase === "speaking" ? 0.55 + level * 0.45 : phase === "idle" ? 0.42 : 0.72
  return (
    <div key={openSeq} className={"ai-stage" + (leaving ? " ai-leaving" : "")} data-phase={phase} style={{ ["--lvl" as string]: glow.toFixed(3) }}>
      <div className="ai-ring" aria-hidden>
        <div className="ai-glow" />
        <div className="ai-glow ai-glow-sharp" />
      </div>
      <div className="ai-sweep" aria-hidden />
      <div ref={card} className="ai-card" role="dialog" aria-label="Aureon Intelligence">
        <div className="ai-head">
          <span className="ai-orb" aria-hidden />
          <span className="ai-title">Aureon</span>
          <span className="ai-chip">{PROVIDER[cfg.provider]}</span>
          <span className="grow" />
          {history.length > 0 && <button type="button" className="ai-icon" aria-label="Nova conversa" title="Nova conversa" onClick={() => { stopAll(); setHistory([]); setAnswer(""); setQuestion(""); setError(""); setDone([]); setPhase("idle") }}><Plus size={15} /></button>}
          <button type="button" className="ai-icon" aria-label="Fechar" title="Fechar (Esc)" onClick={close}><X size={15} /></button>
        </div>
        {(question || answer || error || phase !== "idle") && (
          <div className="ai-body">
            {question && <div className="ai-q">{question}</div>}
            {answer && <div className="ai-a">{answer}{phase === "thinking" && <span className="ai-caret" />}</div>}
            {!answer && phase === "thinking" && <div className="ai-dots" aria-label="Pensando"><i /><i /><i /></div>}
            {done.length > 0 && (
              <div className="ai-done">
                {done.map((a, i) => <span key={i} className={"ai-done-chip" + (a.ok ? "" : " ai-done-fail")}>{a.ok ? <Check size={12} /> : <X size={12} />}{a.label}</span>)}
              </div>
            )}
            {error && <div className="ai-err" role="alert">{error}</div>}
          </div>
        )}
        <form className="ai-input" onSubmit={(e) => { e.preventDefault(); void ask(text, false) }}>
          <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={phase === "listening" ? "Ouvindo… fale à vontade" : naming.current ? "Seu nome…" : name ? `Oi, ${name}! Pergunte à Aureon…` : "Pergunte à Aureon…"}
            aria-label="Pergunta" spellCheck={false} disabled={phase === "listening" || phase === "transcribing"} />
          {busy || phase === "speaking"
            ? <button type="button" className="ai-btn" aria-label="Parar" title="Parar" onClick={() => { stopAll(); setPhase("idle") }}><Square size={13} fill="currentColor" /></button>
            : text.trim()
              ? <button type="submit" className="ai-btn ai-btn-main" aria-label="Enviar"><Send size={15} /></button>
              : <button type="button" className={"ai-btn" + (phase === "listening" ? " ai-btn-live" : "")} aria-label={phase === "listening" ? "Parar de ouvir" : "Falar"}
                  title={hearing ? (phase === "listening" ? "Parar de ouvir" : "Falar") : "Baixe o reconhecimento de voz em Aureon Intelligence"} onClick={() => void listen()}
                  style={{ ["--lvl" as string]: level.toFixed(3) }}>
                  <Mic size={15} />
                </button>}
        </form>
        {phase !== "idle" && <div className="ai-status">{phase === "thinking" && slow ? (cfg.provider === "ollama" ? "Carregando o modelo no PC… a primeira resposta demora mais." : "A IA está demorando um pouco…") : STATUS[phase]}</div>}
      </div>
    </div>
  )
}
