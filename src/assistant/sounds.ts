// Sons da Aureon, gerados na hora (sem arquivo): um toque suave e brilhante ao abrir e um "pronto" curto ao terminar de ouvir.
let ctx: AudioContext | null = null
const ac = () => (ctx ??= new AudioContext())

/** uma nota com ataque macio, brilho (harmônico) e um eco curto, como um sino de vidro */
function bell(c: AudioContext, freq: number, at: number, dur: number, vol: number) {
  const out = c.createGain()
  out.gain.setValueAtTime(0, at)
  out.gain.linearRampToValueAtTime(vol, at + 0.018)
  out.gain.exponentialRampToValueAtTime(0.0001, at + dur)
  const echo = c.createDelay(0.5)
  echo.delayTime.value = 0.11
  const fb = c.createGain()
  fb.gain.value = 0.28
  out.connect(c.destination)
  out.connect(echo); echo.connect(fb); fb.connect(echo); echo.connect(c.destination)
  for (const [mult, g] of [[1, 1], [2, 0.18], [3.01, 0.06]] as const) {
    const o = c.createOscillator()
    const og = c.createGain()
    o.type = "sine"
    o.frequency.setValueAtTime(freq * mult, at)
    og.gain.value = g
    o.connect(og); og.connect(out)
    o.start(at); o.stop(at + dur + 0.05)
  }
}

/** abrir: duas notas subindo (Mi → Si), leve e rápido */
export function playOpen() {
  try {
    const c = ac()
    void c.resume()
    const t = c.currentTime + 0.01
    bell(c, 659.25, t, 0.55, 0.09)
    bell(c, 987.77, t + 0.09, 0.8, 0.08)
  } catch { /* sem áudio */ }
}

/** terminou de ouvir: uma nota curta descendo */
export function playDone() {
  try {
    const c = ac()
    void c.resume()
    const t = c.currentTime + 0.01
    bell(c, 880, t, 0.25, 0.06)
    bell(c, 659.25, t + 0.06, 0.35, 0.05)
  } catch { /* sem áudio */ }
}

/** mede o volume de um áudio tocando (para o brilho acompanhar a voz da Aureon) */
export function followLevel(audio: HTMLAudioElement, onLevel: (v: number) => void): () => void {
  try {
    const c = ac()
    const src = c.createMediaElementSource(audio)
    const an = c.createAnalyser()
    an.fftSize = 512
    src.connect(an); an.connect(c.destination)
    const buf = new Uint8Array(an.fftSize)
    let raf = 0
    const tick = () => {
      an.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v }
      onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 5))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); onLevel(0); try { src.disconnect(); an.disconnect() } catch { /* já solto */ } }
  } catch { return () => {} }
}
