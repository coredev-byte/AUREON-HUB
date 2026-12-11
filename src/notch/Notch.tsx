import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from "react"
import {
  Activity, AppWindow, Bell, BellOff, Check, ChevronRight, Cloud, CloudFog, CloudLightning, CloudRain, CloudSun, Eye, LayoutGrid,
  MonitorUp, Moon, Music2, Pause, Pencil, Play, Radio, Repeat, Snowflake, SkipBack, SkipForward, Sun, Trash2, TriangleAlert, Users, X,
} from "lucide-react"
import { invoke, on } from "@/shared/bridge"
import { appLabel, fmtTime, mediaCommand, useMedia, useNotices, useNow, useSharePublic, useWeather } from "@/shared/hooks"
import { patch, useSection } from "@/shared/state"
import { fmtClock, useTheme } from "@/shared/theme"
import type { MediaSession, Notice, SharePublic, Weather, WeatherKind } from "@/shared/types"
import { initial, reduce, sizeOf, type Mode, type NotchState, type Tab } from "./machine"
import { CarbonoMediaTab } from "./CarbonoMedia"
import { useCoverArt } from "@/shared/coverArt"
import { INTRO_MS, Intro } from "./Intro"
import { placement, useWallpaper, type Wallpaper } from "@/shared/wallpaper"
import type { DisplayInfo } from "@/shared/types"

const params = new URLSearchParams(location.search)
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const IS_PRIMARY = params.get("primary") !== "0"
const DISPLAY = params.get("display") ?? ""

/**
 * Vidro do notch: a mesma ideia dos widgets (a janela transparente não enxerga o papel de parede, então desenha
 * uma cópia dele desfocada e alinhada com a tela). A camada cobre a janela inteira e fica centralizada, como o
 * próprio notch; o recorte do notch só mostra a parte que está atrás dele, então o vidro acompanha o notch
 * abrindo e fechando sem recalcular nada. A imagem é estática: o navegador desfoca uma vez e reaproveita.
 */
function NotchGlass({ wp, display, scale }: { wp: Wallpaper | null; display: DisplayInfo | undefined; scale: number }) {
  if (!wp || wp.kind === "none" || !display) return null
  const W = innerWidth, H = innerHeight, b = 40
  const k = 1 / (scale || 1)
  const box: CSSProperties = { left: "50%", top: -b * k, width: (W + 2 * b) * k, height: (H + 2 * b) * k, marginLeft: (-(W + 2 * b) * k) / 2 }
  if (wp.kind === "color") return <i className="notch-glass" aria-hidden style={{ ...box, backgroundColor: wp.color }} />
  // a janela do notch fica centralizada no topo do monitor (electron/notch/manager.cjs)
  const wx = Math.round((display.bounds.width - W) / 2), wy = 0
  const p = placement(wp.style, wp, { width: display.bounds.width, height: display.bounds.height }, display.scale)
  return (
    <i className="notch-glass" aria-hidden style={{
      ...box, backgroundColor: wp.color ?? "#000", backgroundImage: `url("${wp.url}")`, backgroundRepeat: p.repeat ? "repeat" : "no-repeat",
      backgroundSize: `${p.w * k}px ${p.h * k}px`, backgroundPosition: `${(p.x - wx + b) * k}px ${(p.y - wy + b) * k}px`,
      filter: `blur(${Math.round(26 * k)}px) saturate(1.3)`,
    }} />
  )
}
const WANT_INTRO = params.get("intro") === "1" && !matchMedia("(prefers-reduced-motion: reduce)").matches

export function NotchApp() {
  const settings = useSection("settings")
  const ns = useSection("notch")
  const widgets = useSection("widgets")
  useTheme(settings)
  const share = useSharePublic()
  const { session: rawSession } = useMedia(ns?.mediaSource ?? "")
  // capa do Windows ou, se o player não entregar, a reserva (iTunes/Deezer só com título e artista iguais)
  const coverArt = useCoverArt(rawSession)
  const session = rawSession ? { ...rawSession, art: coverArt } : null
  const [fsHere, setFsHere] = useState(false)
  const [s, dispatch] = useReducer(reduce, undefined, () => initial())
  // vidro: papel de parede e monitor deste notch (só quando o fundo escolhido é Vidro)
  const glassOn = settings?.notchColor === "glass"
  const wallpaper = useWallpaper(glassOn)
  const [displays, setDisplays] = useState<DisplayInfo[]>([])
  useEffect(() => {
    if (!glassOn) return
    const load = () => void invoke("app:info").then((i: { displays: DisplayInfo[] }) => setDisplays(i.displays)).catch(() => {})
    load()
    return on("displays:changed", load)
  }, [glassOn])
  const display = displays.find((d) => String(d.id) === DISPLAY) ?? displays.find((d) => d.primary) ?? displays[0]
  // abertura: uma vez, e nunca com "reduzir animações"
  const [intro, setIntro] = useState(WANT_INTRO)
  useEffect(() => { if (!intro) return; const t = setTimeout(() => setIntro(false), INTRO_MS); return () => clearTimeout(t) }, [intro])
  useEffect(() => { if (settings?.reduceMotion) setIntro(false) }, [settings?.reduceMotion])

  // contexto vindo de fora (transmissão, mídia, configurações, tela cheia)
  const hosting = !!share.active && share.role === "host"
  useEffect(() => {
    dispatch({ type: "ctx", ctx: {
      sharing: hosting, mediaPlaying: !!session?.playing, showMedia: ns?.showMedia ?? true, hoverExpand: ns?.hoverExpand ?? true,
      hoverDelay: ns?.hoverDelay ?? 140, fullscreen: fsHere, notifications: ns?.notifications ?? true,
    } })
  }, [hosting, session?.playing, ns?.showMedia, ns?.hoverExpand, ns?.hoverDelay, ns?.notifications, fsHere])

  useEffect(() => on("notch:fullscreen", (v: boolean) => setFsHere(!!v)), [])
  useEffect(() => on("notch:toggle", () => dispatch({ type: "toggle" })), [])
  // avisos aparecem só no notch do monitor principal (sem repetir em todas as telas)
  useEffect(() => (IS_PRIMARY ? on("notify:new", (n: Notice) => dispatch({ type: "notify", notice: n })) : undefined), [])

  // um temporizador por vez, definido pela máquina
  useEffect(() => {
    if (!s.timer) return
    const t = setTimeout(() => dispatch({ type: s.timer!.event } as never), s.timer.ms)
    return () => clearTimeout(t)
  }, [s.timer?.seq])

  // a janela só "pega" o mouse quando o ponteiro está sobre o desenho do notch
  const shape = useRef<HTMLDivElement>(null)
  const inside = useRef(false)
  useEffect(() => {
    const setInside = (v: boolean) => {
      if (v === inside.current) return
      inside.current = v
      void invoke("notch:interactive", v)
      dispatch({ type: v ? "enter" : "leave" })
    }
    const move = (e: MouseEvent) => {
      const r = shape.current?.getBoundingClientRect()
      if (!r) return
      // as orelhas e uma faixa de 2 px no topo também contam (mais fácil de acertar com o mouse)
      setInside(e.clientX >= r.left - 10 && e.clientX <= r.right + 10 && e.clientY >= 0 && e.clientY <= r.bottom + 2)
    }
    const out = () => setInside(false)
    window.addEventListener("mousemove", move)
    document.addEventListener("mouseleave", out)
    window.addEventListener("blur", out)
    return () => { window.removeEventListener("mousemove", move); document.removeEventListener("mouseleave", out); window.removeEventListener("blur", out) }
  }, [])

  // crescendo usa a mola (passa um pouco e assenta); encolhendo vai direto
  const size = sizeOf(s.mode, { idleClock: ns?.idleClock ?? true, fullscreen: fsHere })
  const prevArea = useRef(size.w * size.h)
  const grow = size.w * size.h > prevArea.current
  useEffect(() => { prevArea.current = size.w * size.h }, [size.w, size.h])
  if (!ns || !settings) return null
  // centralizado no pixel exato da tela: com escala do Windows (125%, 150%) a sobra dos dois lados pode dar meio pixel,
  // e o notch ficava torto/borrado. Ajusta a largura para a sobra ser par em pixels reais.
  const dpr = window.devicePixelRatio || 1, zoom = ns?.scale ?? 1
  let devW = Math.round(size.w * zoom * dpr)
  if ((Math.round(window.innerWidth * dpr) - devW) % 2 !== 0) devW += 1
  const w = devW / (zoom * dpr)
  const style = { "--w": w + "px", "--h": Math.round(size.h * zoom * dpr) / (zoom * dpr) + "px", "--r": size.r + "px" } as CSSProperties
  // em jogo/vídeo em tela cheia o papel de parede não está visível: o notch volta a ser uma película escura
  const glassLayer = glassOn && !fsHere && !!wallpaper && wallpaper.kind !== "none"
  return (
    <div className="notch-stage">
      {intro && <Intro />}
      <div className="notch-zoom" style={{ transform: `scale(${ns.scale})` }}>
        <div
          ref={shape} className="notch" data-mode={fsHere ? "fullscreen" : s.mode} data-grow={grow} data-intro={intro} data-glass={glassOn ? (glassLayer ? "blur" : "tint") : undefined} style={style}
          role="region" aria-label="Notch do Aureon"
          onClick={(e) => { if ((e.target as HTMLElement).closest("button,[data-noclick]")) return; dispatch({ type: "click" }) }}
          onContextMenu={(e) => { e.preventDefault(); void invoke("notch:menu") }}
        >
          <div className="notch-shadow" aria-hidden />
          {/* fundo do notch inteiro (corpo + orelhas) numa peça só; no Vidro, o papel de parede desfocado fica aqui */}
          <div className="notch-skin" aria-hidden>
            {glassLayer && <NotchGlass wp={wallpaper} display={display} scale={ns.scale} />}
          </div>
          <div className="notch-clip">
            {fsHere ? <FullscreenPill share={share} /> : <Content s={s} dispatch={dispatch} share={share} media={session} idleClock={ns.idleClock} widgetsOn={widgets?.enabled ?? true} />}
          </div>
        </div>
      </div>
    </div>
  )
}

type Dispatch = (e: Parameters<typeof reduce>[1]) => void

function Content({ s, dispatch, share, media, idleClock, widgetsOn }: { s: NotchState; dispatch: Dispatch; share: SharePublic; media: MediaSession | null; idleClock: boolean; widgetsOn: boolean }) {
  const shown: Mode = s.mode === "hover" ? (s.ctx.sharing ? "sharing" : s.ctx.showMedia && s.ctx.mediaPlaying ? "media" : "idle") : s.mode
  if (s.mode === "expanded") return <Panel tab={s.tab} dispatch={dispatch} share={share} media={media} widgetsOn={widgetsOn} />
  if (shown === "notification" || shown === "alert") return s.notice ? <NoticeView n={s.notice} dispatch={dispatch} /> : null
  return (
    <div key={shown + (s.mode === "hover" ? "-h" : "")} className="notch-content n-compact">
      {shown === "sharing" && <SharingCompact share={share} hover={s.mode === "hover"} />}
      {shown === "media" && media && <MediaCompact m={media} hover={s.mode === "hover"} />}
      {shown === "idle" && <IdleCompact clock={idleClock || s.mode === "hover"} hover={s.mode === "hover"} />}
    </div>
  )
}

function IdleCompact({ clock, hover }: { clock: boolean; hover: boolean }) {
  const now = useNow(clock ? 60000 : 0)
  const hour12 = !!useSection("settings")?.hour12
  if (!clock) return null
  return (
    <>
      <span className="n-clock">{fmtClock(now, hour12)}</span>
      {hover && <span style={{ color: "var(--sh-muted)", fontSize: 11.5 }}>{now.toLocaleDateString("pt-BR", { weekday: "short", day: "numeric" }).replace(".", "")}</span>}
    </>
  )
}

function MediaCompact({ m, hover }: { m: MediaSession; hover: boolean }) {
  return (
    <>
      {m.art ? <img className="n-art" src={m.art} alt="" /> : <span className="n-art" style={{ display: "grid", placeItems: "center" }}><Music2 size={12} /></span>}
      <span className="truncate grow" style={{ color: "#fff", fontSize: 12, textAlign: "left" }}>{hover ? `${m.title} · ${m.artist}` : m.title}</span>
      <span className="n-bars" data-paused={!m.playing}><i /><i /><i /></span>
    </>
  )
}

function SharingCompact({ share, hover }: { share: SharePublic; hover: boolean }) {
  const now = useNow(1000)
  const elapsed = share.startedAt ? (now.getTime() - share.startedAt) / 1000 : 0
  const warn = share.connection === "poor" || share.connection === "reconnecting"
  return (
    <>
      <span className="n-live"><span className="dot" />AO VIVO</span>
      <span className="n-clock">{fmtTime(elapsed)}</span>
      <span className="grow" />
      {hover && warn && <TriangleAlert size={13} color="var(--warn)" />}
      {!!share.requests && <span style={{ color: "var(--warn)", fontSize: 11.5 }}>{share.requests} pedido{share.requests > 1 ? "s" : ""}</span>}
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--sh-muted)", fontSize: 12 }}><Eye size={13} />{share.viewers ?? 0}</span>
    </>
  )
}

function FullscreenPill({ share }: { share: SharePublic }) {
  return <div className="notch-content n-compact"><span className="n-live" style={{ fontSize: 10.5 }}><span className="dot" />AO VIVO · {share.viewers ?? 0}</span></div>
}

function NoticeView({ n, dispatch }: { n: Notice; dispatch: Dispatch }) {
  const act = (id: string) => { void invoke("notify:action", n.id, id); dispatch({ type: "dismiss" }) }
  const Icon = n.kind === "alert" ? TriangleAlert : n.kind === "request" ? Users : n.kind === "share" ? Radio : n.kind === "media" ? Music2 : n.kind === "game" ? Activity : Bell
  return (
    <div key={n.id} className="notch-content n-notice">
      <span className="n-notice-icon" style={n.kind === "alert" ? { color: "var(--warn)" } : undefined}>{n.image ? <img src={n.image} alt="" /> : <Icon size={18} />}</span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="n-notice-title truncate">{n.title}</div>
        {n.body && <div className="n-notice-body truncate">{n.body}</div>}
      </div>
      {n.actions.length > 0 ? (
        <div className="row" style={{ gap: 6 }}>
          {n.actions.map((a, i) => <button key={a.id} type="button" className={"n-btn " + (i === 0 ? "n-btn-primary" : "")} onClick={() => act(a.id)}>{a.label}</button>)}
        </div>
      ) : (
        <button type="button" className="n-icon-btn" aria-label="Fechar aviso" onClick={() => { void invoke("notify:dismiss", n.id); dispatch({ type: "dismiss" }) }}><X size={15} /></button>
      )}
    </div>
  )
}

/* ───────────── painel aberto ───────────── */
const TABS: { id: Tab; label: string; icon: typeof Sun }[] = [
  { id: "now", label: "Agora", icon: Sun },
  { id: "media", label: "Mídia", icon: Music2 },
  { id: "share", label: "Transmissão", icon: MonitorUp },
  { id: "activity", label: "Atividade", icon: Bell },
]

function Panel({ tab, dispatch, share, media, widgetsOn }: { tab: Tab; dispatch: Dispatch; share: SharePublic; media: MediaSession | null; widgetsOn: boolean }) {
  const live = share.active && share.role === "host"
  return (
    <div className="n-panel">
      <div className="row" style={{ marginBottom: 12 }}>
        <div className="n-tabs" role="tablist" aria-label="Seções do notch">
          {TABS.map((t) => (
            <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} onClick={() => dispatch({ type: "tab", tab: t.id })}>
              <t.icon size={13} />{t.label}{t.id === "share" && live && <span className="dot dot-live" style={{ width: 6, height: 6 }} />}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button type="button" className="n-icon-btn" aria-label={widgetsOn ? "Esconder widgets" : "Mostrar widgets"} title={widgetsOn ? "Esconder widgets" : "Mostrar widgets"} onClick={() => void patch("widgets", { enabled: !widgetsOn })}><LayoutGrid size={15} style={{ opacity: widgetsOn ? 1 : 0.45 }} /></button>
        <button type="button" className="n-icon-btn" aria-label="Editar posição dos widgets" title="Editar posição dos widgets" onClick={() => void patch("widgets", { editMode: true, enabled: true })}><Pencil size={14} /></button>
        <button type="button" className="n-icon-btn" aria-label="Abrir Aureon Hub" title="Abrir Aureon Hub" onClick={() => void invoke("app:open")}><AppWindow size={15} /></button>
      </div>
      <div key={tab} className="grow fade-in" style={{ minHeight: 0 }}>
        {tab === "now" && <NowTab media={media} />}
        {tab === "media" && <CarbonoMediaTab />}
        {tab === "share" && <ShareTab share={share} />}
        {tab === "activity" && <ActivityTab />}
      </div>
    </div>
  )
}

const WX_ICON: Record<WeatherKind, typeof Sun> = { clear: Sun, cloudy: Cloud, fog: CloudFog, rain: CloudRain, snow: Snowflake, storm: CloudLightning }
export function WeatherIcon({ w, size = 20 }: { w: Pick<Weather, "kind" | "isDay">; size?: number }) {
  const I = w.kind === "clear" && !w.isDay ? Moon : w.kind === "cloudy" && w.isDay ? CloudSun : WX_ICON[w.kind]
  return <I size={size} />
}

function NowTab({ media }: { media: MediaSession | null }) {
  const now = useNow(1000)
  const hour12 = !!useSection("settings")?.hour12
  const w = useWeather()
  const ok = w && !("error" in w && !("temp" in w)) ? (w as Weather) : null
  return (
    <div style={{ display: "grid", gridTemplateColumns: "190px 200px 1fr", gap: 10, height: "100%" }}>
      <div className="n-card col" style={{ justifyContent: "center", gap: 2 }}>
        <div className="num" style={{ fontSize: 46, fontWeight: 500, lineHeight: 1, letterSpacing: "-0.03em" }}>{fmtClock(now, hour12)}</div>
        <div style={{ color: "var(--sh-muted)", fontSize: 12 }}>{cap(now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }))}</div>
      </div>
      <div className="n-card col" style={{ justifyContent: "center", gap: 6 }}>
        {ok ? (
          <>
            <div className="row" style={{ gap: 10 }}><WeatherIcon w={ok} size={26} /><span className="num" style={{ fontSize: 30, fontWeight: 500 }}>{Math.round(ok.temp)}°</span></div>
            <div style={{ fontSize: 12 }}>{ok.label}</div>
            <div style={{ fontSize: 11, color: "var(--sh-muted)" }} className="truncate">{ok.city}{ok.days[0] ? ` · ${Math.round(ok.days[0].min)}° / ${Math.round(ok.days[0].max)}°` : ""}</div>
          </>
        ) : (
          <>
            <Cloud size={22} color="var(--sh-dim)" />
            <div style={{ fontSize: 12, color: "var(--sh-muted)" }}>{w && "error" in w && w.error ? w.error : "Carregando clima…"}</div>
          </>
        )}
      </div>
      <div className="n-card" style={{ display: "flex", gap: 12, alignItems: "center" }}>
        {media ? <MiniMedia m={media} /> : <div className="col" style={{ gap: 4, color: "var(--sh-muted)", fontSize: 12 }}><Music2 size={20} />Nada tocando. Abra o Spotify, YouTube Music ou outro player.</div>}
      </div>
    </div>
  )
}

function MiniMedia({ m }: { m: MediaSession }) {
  return (
    <>
      {m.art ? <img src={m.art} alt="" style={{ width: 84, height: 84, borderRadius: 12, objectFit: "cover", flex: "none" }} /> : <div style={{ width: 84, height: 84, borderRadius: 12, background: "var(--sh-2)", display: "grid", placeItems: "center", flex: "none" }}><Music2 size={22} /></div>}
      <div className="col grow" style={{ gap: 6, minWidth: 0 }}>
        <div><div className="truncate" style={{ fontWeight: 600 }}>{m.title}</div><div className="truncate" style={{ color: "var(--sh-muted)", fontSize: 12 }}>{m.artist || appLabel(m.app)}</div></div>
        <Controls m={m} />
      </div>
    </>
  )
}

function Controls({ m, big }: { m: MediaSession; big?: boolean }) {
  return (
    <div className="row" style={{ gap: big ? 14 : 4 }}>
      <button type="button" className="n-icon-btn" aria-label="Anterior" disabled={m.canPrev === false} onClick={() => void mediaCommand("prev", m.app)}><SkipBack size={big ? 18 : 15} /></button>
      <button type="button" className={"n-icon-btn" + (big ? " n-play" : "")} aria-label={m.playing ? "Pausar" : "Tocar"} onClick={() => void mediaCommand("toggle", m.app)}>{m.playing ? <Pause size={big ? 18 : 15} /> : <Play size={big ? 18 : 15} />}</button>
      <button type="button" className="n-icon-btn" aria-label="Próxima" disabled={m.canNext === false} onClick={() => void mediaCommand("next", m.app)}><SkipForward size={big ? 18 : 15} /></button>
    </div>
  )
}

function ShareTab({ share }: { share: SharePublic }) {
  const now = useNow(1000)
  if (!share.active) {
    return (
      <div className="n-card col" style={{ height: "100%", justifyContent: "center", alignItems: "center", gap: 10, textAlign: "center" }}>
        <MonitorUp size={26} color="var(--sh-muted)" />
        <div style={{ fontWeight: 600 }}>Fora de uma sala</div>
        <div style={{ color: "var(--sh-muted)", fontSize: 12, maxWidth: 400 }}>Crie uma sala com nome e senha e mande para os amigos: todo mundo pode transmitir a própria tela e cada um escolhe o que assistir. Nada começa sem você escolher a tela.</div>
        <div className="row"><button type="button" className="n-btn n-btn-primary" onClick={() => void invoke("app:open", "share")}>Criar ou entrar numa sala</button></div>
      </div>
    )
  }
  const sharing = share.role === "host"
  const elapsed = share.startedAt ? (now.getTime() - share.startedAt) / 1000 : 0
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 220px", gap: 10, height: "100%" }}>
      <div className="n-card col" style={{ gap: 12 }}>
        <div className="row">
          {sharing ? <span className="n-live"><span className="dot" />AO VIVO</span> : <span style={{ fontWeight: 600 }}>Na sala</span>}
          <span className="truncate grow" style={{ color: "var(--sh-muted)", fontSize: 12 }}>{sharing ? share.source : share.hostName ? "assistindo " + share.hostName : "ninguém aberto"}</span>
        </div>
        <div className="row" style={{ gap: 26 }}>
          <div className="n-stat"><b>{share.members ?? 1}</b><span>na sala</span></div>
          <div className="n-stat"><b>{share.live ?? 0}</b><span>transmitindo</span></div>
          {sharing && <div className="n-stat"><b>{fmtTime(elapsed)}</b><span>no ar</span></div>}
          {sharing && <div className="n-stat"><b>{share.viewers ?? 0}</b><span>te assistindo</span></div>}
          <div className="n-stat"><b style={{ fontSize: 14, paddingTop: 4, color: CONN_COLOR[share.connection ?? "good"] }}>{CONN[share.connection ?? "good"]}</b><span>conexão</span></div>
        </div>
        <div className="row" style={{ marginTop: "auto" }}>
          {sharing
            ? <button type="button" className="n-btn" onClick={() => void invoke("share:command", "pick-source")}><Repeat size={12} style={{ marginRight: 5, verticalAlign: -1 }} />Trocar tela</button>
            : <button type="button" className="n-btn n-btn-primary" onClick={() => void invoke("share:command", "pick-source")}>Transmitir minha tela</button>}
          <button type="button" className="n-btn" onClick={() => void invoke("app:open", "share")}>Abrir sala <ChevronRight size={12} style={{ verticalAlign: -2 }} /></button>
          <span className="grow" />
          {sharing && <button type="button" className="n-btn n-btn-danger" onClick={() => void invoke("share:command", "stop")}>Parar</button>}
          <button type="button" className="n-btn" onClick={() => void invoke("share:command", "leave")}>Sair</button>
        </div>
      </div>
      <div className="n-card col" style={{ gap: 6 }}>
        <div style={{ fontSize: 11, color: "var(--sh-muted)" }}>Sala</div>
        <div className="truncate" style={{ fontSize: 19, fontWeight: 600 }}>{share.code || "—"}</div>
        <div style={{ fontSize: 11, color: "var(--sh-muted)", marginTop: "auto" }}>{share.requests ? `${share.requests} pedido(s) para entrar: responda no aviso ou na sala.` : share.owner ? "Quem tiver o nome e a senha pede para entrar e você aprova." : "Peça para quem cuida da sala aprovar seus amigos."}</div>
      </div>
    </div>
  )
}
const CONN: Record<string, string> = { good: "boa", fair: "razoável", poor: "fraca", reconnecting: "reconectando", offline: "sem servidor" }
const CONN_COLOR: Record<string, string> = { good: "var(--ok)", fair: "#fff", poor: "var(--warn)", reconnecting: "var(--warn)", offline: "var(--bad)" }

function ActivityTab() {
  const list = useNotices()
  const ns = useSection("notch")
  useEffect(() => { void invoke("notify:read") }, [])
  const time = useCallback((t: number) => new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }), [])
  return (
    <div className="n-card col" style={{ height: "100%", gap: 0, padding: "8px 6px 8px 14px" }}>
      <div className="row" style={{ paddingRight: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 11, color: "var(--sh-muted)" }} className="grow">{list.length ? `${list.length} aviso(s) desta sessão` : "Sem avisos nesta sessão"}</span>
        <button type="button" className="n-icon-btn" title={ns?.notifications ? "Silenciar avisos" : "Ativar avisos"} aria-label={ns?.notifications ? "Silenciar avisos" : "Ativar avisos"} onClick={() => void patch("notch", { notifications: !ns?.notifications })}>{ns?.notifications ? <Bell size={14} /> : <BellOff size={14} />}</button>
        <button type="button" className="n-icon-btn" title="Limpar" aria-label="Limpar avisos" disabled={!list.length} onClick={() => void invoke("notify:clear")}><Trash2 size={14} /></button>
      </div>
      <div className="n-list grow col" style={{ gap: 2 }}>
        {list.map((n) => (
          <div key={n.id} className="row" style={{ padding: "6px 6px 6px 0", gap: 10 }}>
            <span className="num" style={{ fontSize: 11, color: "var(--sh-dim)", width: 38 }}>{time(n.at)}</span>
            <div className="grow" style={{ minWidth: 0 }}><div className="truncate" style={{ fontSize: 12.5, fontWeight: 500 }}>{n.title}</div>{n.body && <div className="truncate" style={{ fontSize: 11.5, color: "var(--sh-muted)" }}>{n.body}</div>}</div>
            {n.actions.length > 0 && n.actions.map((a, i) => <button key={a.id} type="button" className={"n-btn " + (i === 0 ? "n-btn-primary" : "")} onClick={() => void invoke("notify:action", n.id, a.id)}>{i === 0 ? <Check size={12} /> : <X size={12} />}</button>)}
          </div>
        ))}
      </div>
    </div>
  )
}
