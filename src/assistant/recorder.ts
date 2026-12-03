// Microfone → WAV 16 kHz mono (o formato do whisper.cpp). Para sozinho quando você termina de falar.

export interface Recording { stop: () => void; cancel: () => void; done: Promise<string | null> }

/** WAV PCM 16 bits em base64 */
export function encodeWav(samples: Float32Array, rate: number): string {
  const buf = new ArrayBuffer(44 + samples.length * 2)
  const v = new DataView(buf)
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)) }
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE"); w(12, "fmt ")
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true)
  const bytes = new Uint8Array(buf)
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * Começa a ouvir. onLevel recebe o volume (0–1) para o brilho reagir à voz.
 * Termina sozinho depois de ~1,2 s de silêncio (depois de ter ouvido fala), em 20 s, ou em 7 s sem fala nenhuma.
 */
export async function record(onLevel: (v: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
  const ctx = new AudioContext({ sampleRate: 16000 })
  const src = ctx.createMediaStreamSource(stream)
  const proc = ctx.createScriptProcessor(2048, 1, 1)
  const chunks: Float32Array[] = []
  let spoke = false, quietSince = 0, finished = false
  const started = performance.now()
  let resolve!: (v: string | null) => void
  const done = new Promise<string | null>((r) => { resolve = r })

  const finish = (keep: boolean) => {
    if (finished) return
    finished = true
    proc.disconnect(); src.disconnect()
    stream.getTracks().forEach((t) => t.stop())
    void ctx.close()
    onLevel(0)
    if (!keep || !spoke) return resolve(null)
    const total = chunks.reduce((a, c) => a + c.length, 0)
    const all = new Float32Array(total)
    let o = 0
    for (const c of chunks) { all.set(c, o); o += c.length }
    resolve(encodeWav(all, ctx.sampleRate))
  }

  proc.onaudioprocess = (e) => {
    if (finished) return
    const d = new Float32Array(e.inputBuffer.getChannelData(0))
    chunks.push(d)
    let sum = 0
    for (let i = 0; i < d.length; i++) sum += d[i] * d[i]
    const rms = Math.sqrt(sum / d.length)
    onLevel(Math.min(1, rms * 9))
    const now = performance.now()
    if (rms > 0.022) { spoke = true; quietSince = 0 }
    else if (spoke) { if (!quietSince) quietSince = now; else if (now - quietSince > 1200) finish(true) }
    if (now - started > 20000) finish(true)
    if (!spoke && now - started > 7000) finish(false)
  }
  src.connect(proc)
  proc.connect(ctx.destination)
  return { stop: () => finish(true), cancel: () => finish(false), done }
}
