/**
 * 纯离线 Web Audio 提示音与克制微音效引擎（严格还原 sounds.cuedesign.space 真实合成源码）。
 *
 * 特点：
 * - 零外部音频文件、零常驻定时器 / rAF；
 * - AudioContext 懒创建，每次播放按节点 `onended` 自动断开释放；
 * - 暖色主控总线参考 Cue Sounds 线上源码 `$d`（低架 220Hz + 高架 5500Hz + 低通 11kHz + tanh 柔饱和 + 动态压缩）；
 * - 17 个全中文命名预设（16 种质感音色 + 静音）；支持会议模式自动静音与防连响冷却节流；
 * - 支持注入 mock AudioContext，便于纯 Node 单测全量覆盖。
 */
import {
  subscribeIslandSoundEvent,
  type IslandSoundEventKind,
  type IslandSoundEventPayload
} from './islandSoundEvents'

/** 预设音色 ID（与 Rust 侧 `state::SOUND_PRESET_IDS` 100% 对齐）。 */
export type SoundPresetId =
  | 'silent'
  | 'crystal-done'
  | 'glass-droplet'
  | 'soft-chime'
  | 'bloom-chord'
  | 'crisp-send'
  | 'glass-ping'
  | 'bubble-pop'
  | 'wood-tok'
  | 'copy-double'
  | 'triumph-rise'
  | 'morning-bell'
  | 'stream-chime'
  | 'soft-warn'
  | 'deep-alert'
  | 'lock-switch'
  | 'silk-tap'

/** 设置页 7 类重要提示事件键。 */
export type SoundEventCategory =
  | 'orcaDone'
  | 'packDone'
  | 'notification'
  | 'copy'
  | 'success'
  | 'error'
  | 'meetingToggle'

/** 轻量交互微音效类型。 */
export type UiMicroSoundKind = 'tab' | 'toggle-on' | 'toggle-off' | 'tap'

/** 与 Rust 侧 `state::SoundPreferences` 一致的跨窗共享音效配置。 */
export interface SoundPreferences {
  enabled: boolean
  volume: number
  uiMicroSounds: boolean
  muteInMeetingMode: boolean
  orcaDone: SoundPresetId
  packDone: SoundPresetId
  notification: SoundPresetId
  copy: SoundPresetId
  success: SoundPresetId
  error: SoundPresetId
  meetingToggle: SoundPresetId
}

export interface CueSoundPresetMeta {
  id: SoundPresetId
  label: string
  /** 对应 sounds.cuedesign.space 线上真实配方标识（仅用于源码追溯与汇报） */
  sourceRecipe: string
}

/** 17 个音色预设目录（含静音）。 */
export const CUE_SOUND_PRESETS: readonly CueSoundPresetMeta[] = [
  { id: 'silent', label: '静谧静音', sourceRecipe: 'Mute' },
  { id: 'crystal-done', label: '晶莹完成', sourceRecipe: 'Success/Done' },
  { id: 'glass-droplet', label: '玻璃水滴', sourceRecipe: 'Droplet' },
  { id: 'soft-chime', label: '柔和双铃', sourceRecipe: 'Welcome/Two-note hi' },
  { id: 'bloom-chord', label: '暖调和弦', sourceRecipe: 'Welcome/Bloom chord' },
  { id: 'crisp-send', label: '清脆发送', sourceRecipe: 'Success/Sent' },
  { id: 'glass-ping', label: '清澈铃响', sourceRecipe: 'Notify/Ping' },
  { id: 'bubble-pop', label: '气泡弹出', sourceRecipe: 'Pop/Pop' },
  { id: 'wood-tok', label: '木质轻嗒', sourceRecipe: 'Tap/Wood tok' },
  { id: 'copy-double', label: '极简双点', sourceRecipe: 'Success/Copied' },
  { id: 'triumph-rise', label: '上扬捷报', sourceRecipe: 'Celebrate/Achievement' },
  { id: 'morning-bell', label: '风铃提醒', sourceRecipe: 'Glass bead + Bell ring' },
  { id: 'stream-chime', label: '微光脉冲', sourceRecipe: 'AI/Stream end' },
  { id: 'soft-warn', label: '柔和警示', sourceRecipe: 'Error/Soft no + Wrong' },
  { id: 'deep-alert', label: '沉稳报错', sourceRecipe: 'Error/Denied' },
  { id: 'lock-switch', label: '机械落锁', sourceRecipe: 'Toggle/Toggle on + Lock click' },
  { id: 'silk-tap', label: '轻盈落键', sourceRecipe: 'Silk snap + Soft thump' }
] as const

const SOUND_PRESET_SET = new Set<string>(CUE_SOUND_PRESETS.map((item) => item.id))

/** 返回默认声音偏好（与 Rust 侧 100% 一致）。 */
export function defaultSoundPreferences(): SoundPreferences {
  return {
    enabled: true,
    volume: 65,
    uiMicroSounds: true,
    muteInMeetingMode: true,
    orcaDone: 'triumph-rise',
    packDone: 'bloom-chord',
    notification: 'glass-ping',
    copy: 'copy-double',
    success: 'crystal-done',
    error: 'soft-warn',
    meetingToggle: 'lock-switch'
  }
}

export function isValidSoundPresetId(value: unknown): value is SoundPresetId {
  return typeof value === 'string' && SOUND_PRESET_SET.has(value)
}

export function normalizeSoundPreferences(raw?: Partial<SoundPreferences> | null): SoundPreferences {
  const base = defaultSoundPreferences()
  if (!raw || typeof raw !== 'object') return base
  const volNum = Number(raw.volume)
  const volume = Number.isFinite(volNum) ? Math.max(0, Math.min(100, Math.round(volNum))) : base.volume
  return {
    enabled: raw.enabled !== false,
    volume,
    uiMicroSounds: raw.uiMicroSounds !== false,
    muteInMeetingMode: raw.muteInMeetingMode !== false,
    orcaDone: isValidSoundPresetId(raw.orcaDone) ? raw.orcaDone : base.orcaDone,
    packDone: isValidSoundPresetId(raw.packDone) ? raw.packDone : base.packDone,
    notification: isValidSoundPresetId(raw.notification) ? raw.notification : base.notification,
    copy: isValidSoundPresetId(raw.copy) ? raw.copy : base.copy,
    success: isValidSoundPresetId(raw.success) ? raw.success : base.success,
    error: isValidSoundPresetId(raw.error) ? raw.error : base.error,
    meetingToggle: isValidSoundPresetId(raw.meetingToggle) ? raw.meetingToggle : base.meetingToggle
  }
}

/** 将批次 1 预留的 16 种灵动岛事件精确映射到 7 类用户可配置音色槽位。 */
export function mapIslandSoundEventToCategory(kind: IslandSoundEventKind): SoundEventCategory {
  switch (kind) {
    case 'orca-done':
      return 'orcaDone'
    case 'orca-waiting':
      return 'notification'
    case 'pack-done':
      return 'packDone'
    case 'orca-blocked':
    case 'pack-error':
    case 'translation-error':
    case 'alert-warning':
    case 'alert-error':
      return 'error'
    case 'copy-success':
      return 'copy'
    case 'translated':
    case 'route-switched':
      return 'success'
    case 'notification-received':
    case 'mail-received':
    case 'wechat-attention':
      return 'notification'
    case 'meeting-mode-on':
    case 'meeting-mode-off':
      return 'meetingToggle'
  }
}

/** 判断会议模式下是否应自动静音全部提示音与交互微音效。 */
export function shouldMuteForMeetingMode(
  prefs: SoundPreferences,
  hideFromCapture: boolean
): boolean {
  return Boolean(hideFromCapture && prefs.muteInMeetingMode)
}

/* ---------- 最小 AudioContext 兼容接口（便于离线与 Node mock 单测） ---------- */

interface ParamLike {
  value: number
  setValueAtTime(value: number, startTime: number): void
  linearRampToValueAtTime(value: number, endTime: number): void
  exponentialRampToValueAtTime(value: number, endTime: number): void
}

interface AudioNodeLike {
  connect(dest: unknown): unknown
  disconnect(): void
}

interface GainNodeLike extends AudioNodeLike {
  gain: ParamLike
}

interface OscNodeLike extends AudioNodeLike {
  type: OscillatorType
  detune?: { value: number }
  frequency: ParamLike
  start(when?: number): void
  stop(when?: number): void
  onended: (() => void) | null
}

interface BiquadNodeLike extends AudioNodeLike {
  type: BiquadFilterType
  frequency: ParamLike
  Q: { value: number }
  gain: { value: number }
}

interface BufferLike {
  getChannelData(channel: number): Float32Array
}

interface BufferSourceLike extends AudioNodeLike {
  buffer: BufferLike | null
  start(when?: number): void
  stop(when?: number): void
  onended: (() => void) | null
}

interface WaveShaperLike extends AudioNodeLike {
  curve: Float32Array | null
  oversample?: OverSampleType
}

interface CompressorLike extends AudioNodeLike {
  threshold: { value: number }
  ratio: { value: number }
  attack: { value: number }
  release: { value: number }
}

export interface AudioContextLike {
  state: AudioContextState
  currentTime: number
  sampleRate: number
  destination: unknown
  resume?: () => Promise<void> | void
  suspend?: () => Promise<void> | void
  createOscillator(): OscNodeLike
  createGain(): GainNodeLike
  createBiquadFilter(): BiquadNodeLike
  createBuffer(channels: number, length: number, sampleRate: number): BufferLike
  createBufferSource(): BufferSourceLike
  createWaveShaper?: () => WaveShaperLike
  createDynamicsCompressor?: () => CompressorLike
}

/* ---------- 还原自 sounds.cuedesign.space 线上 bundle 的真实 Web Audio 原语 ---------- */

function safeDisconnect(node: { disconnect?: () => void } | null | undefined): void {
  try {
    node?.disconnect?.()
  } catch {
    // 忽略节点已断开的异常
  }
}

/** 对应 Cue 源码 `Ld`：1e-4 起振 -> linearRamp 峰值 -> exponentialRamp 归零。 */
function envExp(gain: GainNodeLike, t: number, peak: number, attack: number, decay: number): void {
  const safePeak = Math.max(0.0002, peak)
  const safeAtk = Math.max(0.0005, attack)
  const safeDec = Math.max(0.005, decay)
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.linearRampToValueAtTime(safePeak, t + safeAtk)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + safeAtk + safeDec)
}

interface ToneOpts {
  f: number
  f2?: number
  glide?: number
  type?: OscillatorType
  peak?: number
  attack?: number
  decay?: number
  detune?: number
}

/** 对应 Cue 源码 `d`：振荡器 + 可选滑音 + 自动断连释放。 */
function playTone(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  opts: ToneOpts
): OscNodeLike {
  const {
    f,
    f2,
    glide,
    type = 'sine',
    peak = 0.3,
    attack = 0.003,
    decay = 0.12,
    detune = 0
  } = opts
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  if (osc.detune) osc.detune.value = detune
  osc.frequency.setValueAtTime(Math.max(20, f), t)
  if (f2 !== undefined && f2 > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + (glide ?? decay))
  }
  envExp(gain, t, peak, attack, decay)
  osc.connect(gain)
  gain.connect(dest)
  osc.onended = () => {
    safeDisconnect(osc)
    safeDisconnect(gain)
  }
  osc.start(t)
  osc.stop(t + attack + decay + 0.05)
  return osc
}

const noiseBufferCache = new WeakMap<object, { sampleRate: number; buffer: BufferLike }>()

/** 对应 Cue 源码 `Nd`：固定种子 11 + LCG(16807) 粉化噪声缓冲，按 Context 单次缓存。 */
function createSeededNoiseSource(ctx: AudioContextLike): BufferSourceLike {
  let cached = noiseBufferCache.get(ctx as unknown as object)
  if (!cached || cached.sampleRate !== ctx.sampleRate) {
    const len = Math.max(1024, Math.min(ctx.sampleRate, 48000))
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = buffer.getChannelData(0)
    let seed = 11
    let pink = 0
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 16807) % 2147483647
      const white = (seed / 2147483647) * 2 - 1
      pink = (pink + 0.04 * white) / 1.04
      data[i] = white * 0.6 + pink * 3
    }
    cached = { sampleRate: ctx.sampleRate, buffer }
    noiseBufferCache.set(ctx as unknown as object, cached)
  }
  const src = ctx.createBufferSource()
  src.buffer = cached.buffer
  return src
}

interface NoiseOpts {
  freq?: number
  freq2?: number
  q?: number
  type?: BiquadFilterType
  peak?: number
  attack?: number
  decay?: number
}

/** 对应 Cue 源码 `M`：滤波噪声突发 + 自动释放。 */
function playNoiseBurst(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  opts: NoiseOpts
): void {
  const {
    freq = 3000,
    freq2,
    q = 1,
    type = 'bandpass',
    peak = 0.2,
    attack = 0.001,
    decay = 0.03
  } = opts
  const src = createSeededNoiseSource(ctx)
  const filter = ctx.createBiquadFilter()
  const gain = ctx.createGain()
  filter.type = type
  filter.Q.value = q
  filter.frequency.setValueAtTime(Math.max(40, freq), t)
  if (freq2 !== undefined && freq2 > 0) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freq2), t + attack + decay)
  }
  envExp(gain, t, peak, attack, decay)
  src.connect(filter)
  filter.connect(gain)
  gain.connect(dest)
  src.onended = () => {
    safeDisconnect(src)
    safeDisconnect(filter)
    safeDisconnect(gain)
  }
  src.start(t)
  src.stop(t + attack + decay + 0.05)
}

/** 对应 Cue 源码 `O`：微瞬态敲击 + 可选半频圆润正弦主体。 */
function playClickTransient(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  opts: {
    f?: number
    q?: number
    type?: BiquadFilterType
    peak?: number
    decay?: number
    attack?: number
    round?: boolean
  }
): void {
  const {
    f = 3000,
    q = 2,
    type = 'bandpass',
    peak = 0.4,
    decay = 0.01,
    attack = 0.0005,
    round = true
  } = opts
  playNoiseBurst(ctx, dest, t, { freq: f, q, type, peak: peak * 0.8, attack, decay })
  if (!round) return
  const bodyF = Math.max(260, Math.min(2200, f * 0.5))
  playTone(ctx, dest, t, {
    f: bodyF * 1.12,
    f2: bodyF,
    glide: 0.02,
    peak: peak * 0.22,
    attack: 0.0015,
    decay: Math.max(0.025, decay * 3)
  })
}

/** 对应 Cue 源码 `je` / `Ie` / `Pe` / `Le`：多泛音叠加建模。 */
function playHarmonics(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  baseFreq: number,
  partials: readonly (readonly [number, number, number])[],
  peak = 0.2
): void {
  for (const [ratio, amp, dec] of partials) {
    playTone(ctx, dest, t, {
      f: baseFreq * ratio,
      peak: peak * amp,
      attack: 0.0008,
      decay: dec
    })
  }
}

function playGlassTone(ctx: AudioContextLike, dest: AudioNodeLike, t: number, f: number, peak = 0.08, len = 0.35): void {
  playHarmonics(
    ctx,
    dest,
    t,
    f,
    [
      [1, 1, len],
      [2.32, 0.35, len * 0.6],
      [4.25, 0.15, len * 0.3]
    ],
    peak
  )
}

function playMarimbaTone(ctx: AudioContextLike, dest: AudioNodeLike, t: number, f: number, peak = 0.25, len = 0.08): void {
  playHarmonics(
    ctx,
    dest,
    t,
    f,
    [
      [1, 1, len],
      [2.57, 0.35, len * 0.4],
      [4.1, 0.12, len * 0.2]
    ],
    peak
  )
}

function playClearBellTone(ctx: AudioContextLike, dest: AudioNodeLike, t: number, f: number, peak = 0.06, len = 0.3): void {
  playHarmonics(
    ctx,
    dest,
    t,
    f,
    [
      [1, 1, len],
      [1.34, 0.7, len * 0.8],
      [1.87, 0.45, len * 0.6],
      [2.71, 0.25, len * 0.4]
    ],
    peak
  )
}

/** 对应 Cue 源码 `G`：带通噪声扫频气流。 */
function playBandSweep(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  opts: { f1?: number; f2?: number; q?: number; dur?: number; peak?: number; rise?: number }
): void {
  const { f1 = 600, f2 = 2400, q = 1.2, dur = 0.25, peak = 0.3, rise = 0.4 } = opts
  const src = createSeededNoiseSource(ctx)
  const filter = ctx.createBiquadFilter()
  const gain = ctx.createGain()
  filter.type = 'bandpass'
  filter.Q.value = q
  filter.frequency.setValueAtTime(Math.max(40, f1), t)
  filter.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t + dur)
  gain.gain.setValueAtTime(0.0001, t)
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + dur * rise)
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(filter)
  filter.connect(gain)
  gain.connect(dest)
  src.onended = () => {
    safeDisconnect(src)
    safeDisconnect(filter)
    safeDisconnect(gain)
  }
  src.start(t)
  src.stop(t + dur + 0.05)
}

/** 对应 Cue 源码 `ca`：双算子 FM 钟声。 */
function playFmBell(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  opts: { f: number; ratio?: number; index?: number; peak?: number; decay?: number; idecay?: number }
): void {
  const { f, ratio = 1.4, index = 2, peak = 0.2, decay = 0.6, idecay = 0 } = opts
  const carrier = ctx.createOscillator()
  const mod = ctx.createOscillator()
  const modGain = ctx.createGain()
  const outGain = ctx.createGain()
  const endAt = t + decay + 0.05
  carrier.frequency.setValueAtTime(f, t)
  mod.frequency.setValueAtTime(f * ratio, t)
  modGain.gain.setValueAtTime(Math.max(1, f * index), t)
  modGain.gain.exponentialRampToValueAtTime(1, t + (idecay || decay * 0.5))
  outGain.gain.setValueAtTime(0.0001, t)
  outGain.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + 0.002)
  outGain.gain.exponentialRampToValueAtTime(0.0001, t + decay)
  mod.connect(modGain)
  modGain.connect(carrier.frequency)
  carrier.connect(outGain)
  outGain.connect(dest)
  carrier.onended = () => {
    safeDisconnect(carrier)
    safeDisconnect(mod)
    safeDisconnect(modGain)
    safeDisconnect(outGain)
  }
  carrier.start(t)
  mod.start(t)
  carrier.stop(endAt)
  mod.stop(endAt)
}

/** 对应 Cue 源码 `kl`：双锯齿微失谐 + 低通滤波暖调警报。 */
function playWarmSaw(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  f: number,
  decay: number,
  peak = 0.16,
  cutoff = 900
): void {
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'
  lp.frequency.setValueAtTime(cutoff, t)
  lp.Q.value = 0.8
  lp.connect(dest)
  playTone(ctx, lp, t, { f, type: 'sawtooth', peak, attack: 0.006, decay })
  const last = playTone(ctx, lp, t, { f: f * 1.012, type: 'sawtooth', peak: peak * 0.6, attack: 0.006, decay })
  const prevOnEnded = last.onended
  last.onended = () => {
    prevOnEnded?.()
    safeDisconnect(lp)
  }
}

/* ---------- 16 种音色配方实现（忠实还原 sounds.cuedesign.space 线上配方） ---------- */

function synthPreset(ctx: AudioContextLike, dest: AudioNodeLike, t: number, presetId: SoundPresetId): void {
  switch (presetId) {
    case 'silent':
      return
    case 'crystal-done':
      // Success/Done: 1900Hz + 2850Hz 玻璃泛音
      playGlassTone(ctx, dest, t, 1900, 0.16, 0.3)
      playGlassTone(ctx, dest, t + 0.09, 2850, 0.18, 0.45)
      return
    case 'glass-droplet':
      // Droplet: 1500->480Hz 滑落 + +85ms 1900->900Hz 回声
      playTone(ctx, dest, t, { f: 1500, f2: 480, glide: 0.045, peak: 0.36, attack: 0.002, decay: 0.13 })
      playTone(ctx, dest, t + 0.085, { f: 1900, f2: 900, glide: 0.03, peak: 0.09, attack: 0.002, decay: 0.07 })
      return
    case 'soft-chime':
      // Welcome/Two-note hi: A5 (880Hz) -> E6 (1318.5Hz)
      playGlassTone(ctx, dest, t, 880, 0.22, 0.22)
      playGlassTone(ctx, dest, t + 0.14, 1318.5, 0.26, 0.42)
      return
    case 'bloom-chord': {
      // Welcome/Bloom chord: D5 / F#5 / A5 / D6 晶莹错拍和弦
      const notes: readonly [number, number, number][] = [
        [0, 587.33, 0.15],
        [0.04, 739.99, 0.14],
        [0.08, 880, 0.16],
        [0.2, 1174.66, 0.14]
      ]
      for (const [offset, freq, peak] of notes) {
        playGlassTone(ctx, dest, t + offset, freq, peak, 0.52)
      }
      return
    }
    case 'crisp-send':
      // Success/Sent: 500->4200Hz 带通扫频 + 5kHz 高通轻嗒
      playBandSweep(ctx, dest, t, { f1: 500, f2: 4200, q: 1.6, dur: 0.24, peak: 0.2, rise: 0.5 })
      playClickTransient(ctx, dest, t + 0.24, { type: 'highpass', f: 5000, q: 0.7, peak: 0.12, decay: 0.003 })
      return
    case 'glass-ping':
      // Notify/Ping: 7kHz 微瞬态 + 2700Hz 清澈四泛音铃
      playClickTransient(ctx, dest, t, { f: 7000, q: 3, peak: 0.16, decay: 0.003 })
      playClearBellTone(ctx, dest, t, 2700, 0.12, 0.58)
      return
    case 'bubble-pop':
      // Pop/Pop: 380->1100Hz 上滑 + 1500Hz 低通轻噗
      playTone(ctx, dest, t, { f: 380, f2: 1100, glide: 0.025, peak: 0.36, attack: 0.002, decay: 0.055 })
      playClickTransient(ctx, dest, t, { type: 'lowpass', f: 1500, q: 1, peak: 0.16, decay: 0.006 })
      return
    case 'wood-tok':
      // Tap/Wood tok: 2600Hz 瞬态 + 820Hz 木琴泛音
      playClickTransient(ctx, dest, t, { f: 2600, q: 1.5, peak: 0.26, decay: 0.004 })
      playMarimbaTone(ctx, dest, t, 820, 0.28, 0.11)
      return
    case 'copy-double':
      // Success/Copied: 3200Hz 双泛音轻点
      playGlassTone(ctx, dest, t, 3200, 0.11, 0.08)
      playGlassTone(ctx, dest, t + 0.05, 3200, 0.13, 0.12)
      return
    case 'triumph-rise': {
      // Celebrate/Achievement: D5 -> F#5 -> A5 -> D6 上扬捷报 + 温暖低音垫
      const seq: readonly [number, number, number, number][] = [
        [0, 587.33, 0.13, 0.2],
        [0.065, 739.99, 0.14, 0.22],
        [0.13, 880, 0.15, 0.26],
        [0.195, 1174.66, 0.18, 0.62]
      ]
      for (const [offset, freq, peak, len] of seq) {
        playGlassTone(ctx, dest, t + offset, freq, peak, len)
      }
      playTone(ctx, dest, t + 0.2, { f: 293.66, peak: 0.12, attack: 0.008, decay: 0.48 })
      return
    }
    case 'morning-bell':
      // Glass bead + Icons/Bell ring: FM 玻璃钟
      playFmBell(ctx, dest, t, { f: 1760, ratio: 1.414, index: 0.9, peak: 0.18, decay: 0.45, idecay: 0.24 })
      playFmBell(ctx, dest, t + 0.12, { f: 2240, ratio: 2.4, index: 0.6, peak: 0.08, decay: 0.42, idecay: 0.18 })
      return
    case 'stream-chime':
      // AI/Stream end: 三连 1900Hz 微点 + 1175Hz 落音
      playTone(ctx, dest, t, { f: 1900, peak: 0.08, attack: 0.001, decay: 0.02 })
      playTone(ctx, dest, t + 0.04, { f: 1900, peak: 0.08, attack: 0.001, decay: 0.02 })
      playTone(ctx, dest, t + 0.08, { f: 1900, peak: 0.08, attack: 0.001, decay: 0.02 })
      playTone(ctx, dest, t + 0.13, { f: 1175, peak: 0.18, attack: 0.004, decay: 0.32 })
      return
    case 'soft-warn':
      // Error/Soft no + Wrong: 520->380Hz 温和滑降 + 330/240Hz 木质双叩
      playTone(ctx, dest, t, { f: 520, f2: 380, glide: 0.12, peak: 0.18, attack: 0.002, decay: 0.14 })
      playMarimbaTone(ctx, dest, t + 0.01, 330, 0.2, 0.08)
      playMarimbaTone(ctx, dest, t + 0.11, 240, 0.22, 0.12)
      return
    case 'deep-alert':
      // Error/Denied: 140Hz 低通 700Hz 双锯齿沉稳双脉
      playWarmSaw(ctx, dest, t, 140, 0.095, 0.15, 700)
      playWarmSaw(ctx, dest, t + 0.13, 140, 0.095, 0.15, 700)
      return
    case 'lock-switch':
      // Toggle/Toggle on + Lock click: 轻扫频 + 1400Hz 机械落锁 + 980Hz 余鸣
      playBandSweep(ctx, dest, t, { f1: 900, f2: 2400, q: 2, dur: 0.065, peak: 0.1, rise: 0.6 })
      playClickTransient(ctx, dest, t + 0.06, { f: 1400, q: 3, peak: 0.38, decay: 0.012 })
      playClearBellTone(ctx, dest, t + 0.06, 980, 0.06, 0.14)
      return
    case 'silk-tap':
      // Silk snap + Soft thump: 4kHz 极轻高通轻触 + 2300->3300Hz 微点
      playNoiseBurst(ctx, dest, t, { type: 'highpass', freq: 4000, q: 0.7, peak: 0.24, decay: 0.008 })
      playTone(ctx, dest, t, { f: 2300, f2: 3300, glide: 0.02, peak: 0.09, attack: 0.001, decay: 0.035 })
      return
  }
}

function synthMicroSound(
  ctx: AudioContextLike,
  dest: AudioNodeLike,
  t: number,
  kind: UiMicroSoundKind
): void {
  switch (kind) {
    case 'tab':
      playNoiseBurst(ctx, dest, t, { type: 'highpass', freq: 4200, q: 0.7, peak: 0.18, decay: 0.007 })
      playTone(ctx, dest, t, { f: 1850, f2: 2450, glide: 0.018, peak: 0.06, attack: 0.001, decay: 0.028 })
      return
    case 'tap':
      playClickTransient(ctx, dest, t, { f: 2600, q: 1.8, peak: 0.16, decay: 0.005 })
      return
    case 'toggle-on':
      playBandSweep(ctx, dest, t, { f1: 900, f2: 2600, q: 2, dur: 0.055, peak: 0.09, rise: 0.6 })
      playClickTransient(ctx, dest, t + 0.05, { f: 3400, q: 4, peak: 0.24, decay: 0.005 })
      playMarimbaTone(ctx, dest, t + 0.05, 1250, 0.11, 0.045)
      return
    case 'toggle-off':
      playBandSweep(ctx, dest, t, { f1: 2400, f2: 800, q: 2, dur: 0.055, peak: 0.09, rise: 0.6 })
      playClickTransient(ctx, dest, t + 0.05, { f: 2000, q: 4, peak: 0.24, decay: 0.006 })
      playMarimbaTone(ctx, dest, t + 0.05, 700, 0.11, 0.045)
      return
  }
}

/* ---------- 懒初始化单例暖色主控总线与冷却节流 ---------- */

/** 音效播完后的静息自动挂起延迟（毫秒）：覆盖最长音色 + 动态压缩尾音并留足静音余量。 */
const AUDIO_IDLE_SUSPEND_DELAY_MS = 1600

let sharedCtx: AudioContextLike | null = null
let sharedBus: { input: GainNodeLike; master: GainNodeLike } | null = null
let customCtxFactory: (() => AudioContextLike | null) | null = null
let idleSuspendTimer: ReturnType<typeof setTimeout> | null = null
let playbackGeneration = 0
let pendingSuspendPromise: Promise<void> | null = null
const lastPlayedAt = new Map<string, number>()

function clearIdleSuspendTimer(): void {
  if (idleSuspendTimer !== null) {
    clearTimeout(idleSuspendTimer)
    idleSuspendTimer = null
  }
}

function ensureContextResumed(ctx: AudioContextLike): void {
  if (ctx.state !== 'suspended' || typeof ctx.resume !== 'function') return
  try {
    const maybe = ctx.resume()
    if (maybe && typeof (maybe as Promise<void>).catch === 'function') {
      ;(maybe as Promise<void>).catch(() => {})
    }
  } catch {
    // 忽略宿主或浏览器拒绝恢复音频上下文
  }
}

function scheduleIdleSuspend(ctx: AudioContextLike, generation: number): void {
  clearIdleSuspendTimer()
  if (typeof ctx.suspend !== 'function') return
  const timer = setTimeout(() => {
    idleSuspendTimer = null
    // 期间若有新一轮播音或上下文已切换/关闭，严禁误挂起
    if (generation !== playbackGeneration || sharedCtx !== ctx) return
    if (ctx.state === 'suspended' || ctx.state === 'closed') return
    try {
      const maybe = ctx.suspend?.()
      if (maybe && typeof (maybe as Promise<void>).then === 'function') {
        const tracked = (maybe as Promise<void>).catch(() => {})
        pendingSuspendPromise = tracked
        tracked.finally(() => {
          if (pendingSuspendPromise === tracked) {
            pendingSuspendPromise = null
          }
        })
      }
    } catch {
      // 忽略上下文已关闭或挂起被拒绝
    }
  }, AUDIO_IDLE_SUSPEND_DELAY_MS)
  // Node 自动化单测环境下释放定时句柄引用，避免拖慢测试进程退出
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    ;(timer as { unref?: () => void }).unref?.()
  }
  idleSuspendTimer = timer
}

/** 供自动化单测注入 mock AudioContext 或重置引擎缓存。 */
export function __setSoundAudioContextFactoryForTest(
  factory: (() => AudioContextLike | null) | null
): void {
  clearIdleSuspendTimer()
  playbackGeneration += 1
  pendingSuspendPromise = null
  customCtxFactory = factory
  sharedCtx = null
  sharedBus = null
  lastPlayedAt.clear()
}

function getOrCreateContext(): AudioContextLike | null {
  if (sharedCtx) return sharedCtx
  try {
    if (customCtxFactory) {
      sharedCtx = customCtxFactory()
      return sharedCtx
    }
    if (typeof window === 'undefined') return null
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctor) return null
    sharedCtx = new Ctor() as unknown as AudioContextLike
    return sharedCtx
  } catch {
    return null
  }
}

/** 参考 Cue 源码 `$d` 构建暖色主控总线（仅首次发声时创建一次）。 */
function getOrCreateMasterBus(
  ctx: AudioContextLike
): { input: GainNodeLike; master: GainNodeLike } | null {
  if (sharedBus) return sharedBus
  try {
    const input = ctx.createGain()
    input.gain.value = 1
    const master = ctx.createGain()
    master.gain.value = 0.65

    const lowShelf = ctx.createBiquadFilter()
    lowShelf.type = 'lowshelf'
    lowShelf.frequency.value = 220
    lowShelf.gain.value = 2.5

    const highShelf = ctx.createBiquadFilter()
    highShelf.type = 'highshelf'
    highShelf.frequency.value = 5500
    highShelf.gain.value = -5

    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 11000
    lp.Q.value = 0.5

    let tail: AudioNodeLike = lp
    if (ctx.createWaveShaper) {
      const shaper = ctx.createWaveShaper()
      const n = 512
      const curve = new Float32Array(n)
      const norm = Math.tanh(1.6)
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * 2 - 1
        curve[i] = Math.tanh(x * 1.6) / norm
      }
      shaper.curve = curve
      shaper.oversample = '2x'
      tail.connect(shaper)
      tail = shaper
    }

    input.connect(lowShelf)
    lowShelf.connect(highShelf)
    highShelf.connect(lp)

    if (ctx.createDynamicsCompressor) {
      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -18
      comp.ratio.value = 2.5
      comp.attack.value = 0.004
      comp.release.value = 0.12
      tail.connect(comp)
      comp.connect(master)
    } else {
      tail.connect(master)
    }
    master.connect(ctx.destination)
    sharedBus = { input, master }
    return sharedBus
  } catch {
    return null
  }
}

function resumeAndRun(
  volume0To100: number,
  render: (ctx: AudioContextLike, dest: AudioNodeLike, now: number) => void
): boolean {
  const ctx = getOrCreateContext()
  if (!ctx) return false
  const bus = getOrCreateMasterBus(ctx)
  if (!bus) return false
  try {
    const gen = ++playbackGeneration
    clearIdleSuspendTimer()
    const wasSuspended = ctx.state === 'suspended'
    if (wasSuspended) {
      ensureContextResumed(ctx)
    }
    // 竞态防护：若上一轮静息挂起 Promise 尚未落定，待其完成后补检并恢复，防止新音效被吞声
    const inflightSuspend = pendingSuspendPromise
    if (inflightSuspend) {
      inflightSuspend.finally(() => {
        if (playbackGeneration === gen && sharedCtx === ctx && ctx.state === 'suspended') {
          ensureContextResumed(ctx)
        }
      })
    }
    const clampedVol = Number.isFinite(volume0To100)
      ? Math.max(0, Math.min(100, volume0To100))
      : 65
    bus.master.gain.value = (clampedVol / 100) * 0.9
    // 从挂起态冷唤醒时多留 10ms 极短起音缓冲，避免切头或爆音
    const leadSec = wasSuspended ? 0.015 : 0.005
    render(ctx, bus.input, ctx.currentTime + leadSec)
    scheduleIdleSuspend(ctx, gen)
    return true
  } catch {
    return false
  }
}

function checkCooldown(bucket: string, cooldownMs: number, nowMs = Date.now()): boolean {
  const prev = lastPlayedAt.get(bucket) ?? 0
  if (nowMs - prev < cooldownMs) return false
  lastPlayedAt.set(bucket, nowMs)
  return true
}

/** 试听指定音色（设置页一点即响，不受总开关与冷却限制；仅 `silent` 跳过）。 */
export function playSoundPreset(presetId: SoundPresetId, volume0To100: number): boolean {
  if (presetId === 'silent' || volume0To100 <= 0) return false
  return resumeAndRun(volume0To100, (ctx, dest, now) => {
    synthPreset(ctx, dest, now, presetId)
  })
}

/** 按灵动岛 16 类事件触发对应音色，受总开关、会议模式自动静音与冷却节流保护。 */
export function playSoundForEvent(
  kind: IslandSoundEventKind,
  prefs: SoundPreferences,
  hideFromCapture: boolean,
  nowMs = Date.now()
): boolean {
  if (!prefs.enabled || prefs.volume <= 0) return false
  // 切换会议隐身自身的提示音永远放行反馈，开启后的其余通知才按静音策略抑制
  const isMeetingToggle = kind === 'meeting-mode-on' || kind === 'meeting-mode-off'
  if (!isMeetingToggle && shouldMuteForMeetingMode(prefs, hideFromCapture)) return false
  const category = mapIslandSoundEventToCategory(kind)
  const presetId = prefs[category]
  if (!presetId || presetId === 'silent') return false
  const cooldownMs = kind === 'copy-success' ? 80 : 120
  if (!checkCooldown(`ev:${category}`, cooldownMs, nowMs)) return false
  return playSoundPreset(presetId, prefs.volume)
}

/** 播放克制的轻量交互微音效（切页、开关、轻点），受总开关、微音效开关与会议模式静音保护。 */
export function playUiMicroSound(
  kind: UiMicroSoundKind,
  prefs: SoundPreferences,
  hideFromCapture: boolean,
  nowMs = Date.now()
): boolean {
  if (!prefs.enabled || !prefs.uiMicroSounds || prefs.volume <= 0) return false
  if (shouldMuteForMeetingMode(prefs, hideFromCapture)) return false
  if (!checkCooldown(`ui:${kind}`, 65, nowMs)) return false
  const scaledVolume = Math.max(4, Math.round(prefs.volume * 0.55))
  return resumeAndRun(scaledVolume, (ctx, dest, now) => {
    synthMicroSound(ctx, dest, now, kind)
  })
}

/** 在 `bar` 主窗挂载唯一一次事件总线订阅桥接，严禁在多窗口重复订阅导致双响。 */
export function installIslandSoundBridge(
  readState: () => { prefs: SoundPreferences; hideFromCapture: boolean }
): () => void {
  return subscribeIslandSoundEvent((payload: IslandSoundEventPayload) => {
    const { prefs, hideFromCapture } = readState()
    playSoundForEvent(payload.kind, prefs, hideFromCapture)
  })
}
