// 브라우저 Web Audio API 기반 오디오 처리 유틸
// (MP3 인코더는 용량이 커서 실제 내보낼 때 동적 import로 불러옵니다)

export const round3 = (n) => Math.round(n * 1000) / 1000
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

// 초 → "m:ss.mmm" 표기
export function formatTime(sec) {
  if (!isFinite(sec)) return '0:00.000'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  const ms = Math.round((sec - Math.floor(sec)) * 1000)
  return `${m}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
}

// 파형 그리기용 min/max 추출.
// [from, to] 구간(초)을 width 픽셀로 압축해 픽셀마다 최소·최대 진폭을 구한다.
// 확대해서 픽셀당 샘플이 1개 미만이 되면 샘플 값을 그대로 반복해 계단 형태로 그려진다.
export function computePeaks(buffer, width, from = 0, to = null) {
  const ch0 = buffer.getChannelData(0)
  const sr = buffer.sampleRate
  const s = clamp(Math.floor(from * sr), 0, ch0.length - 1)
  const e = clamp(Math.ceil((to == null ? buffer.duration : to) * sr), s + 1, ch0.length)
  const span = e - s
  const min = new Float32Array(width)
  const max = new Float32Array(width)
  for (let i = 0; i < width; i++) {
    const a = s + Math.floor((i / width) * span)
    const b = Math.max(a + 1, s + Math.floor(((i + 1) / width) * span))
    let lo = Infinity
    let hi = -Infinity
    for (let j = a; j < b && j < ch0.length; j++) {
      const v = ch0[j]
      if (v < lo) lo = v
      if (v > hi) hi = v
    }
    min[i] = lo === Infinity ? 0 : lo
    max[i] = hi === -Infinity ? 0 : hi
  }
  return { min, max }
}

// [start, end] 구간만 잘라 새 AudioBuffer 반환
export function sliceBuffer(ctx, buffer, start, end) {
  const sr = buffer.sampleRate
  const s = clamp(Math.floor(start * sr), 0, buffer.length)
  const e = clamp(Math.floor(end * sr), s, buffer.length)
  const len = Math.max(1, e - s)
  const out = ctx.createBuffer(buffer.numberOfChannels, len, sr)
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    out.getChannelData(ch).set(buffer.getChannelData(ch).subarray(s, e))
  }
  return out
}

// [start, end] 구간을 무음으로 만든 새 버퍼를 반환 (전체 길이는 그대로).
// 경계에서 '틱' 소리가 나지 않게 구간 안쪽 3ms를 짧게 페이드한다.
// removed 는 되돌리기용 원본 샘플 — restoreRegion 에 그대로 넘긴다.
export function silenceRegion(ctx, buffer, start, end) {
  const sr = buffer.sampleRate
  const out = sliceBuffer(ctx, buffer, 0, buffer.duration + 1)
  const s = clamp(Math.floor(start * sr), 0, out.length)
  // 화면의 초 값은 ms 단위로 반올림돼 있어, 곡 끝까지면 마지막 샘플까지 포함시킨다
  const e = end >= buffer.duration - 0.001 ? out.length : clamp(Math.floor(end * sr), s, out.length)
  const ramp = Math.min(Math.floor(0.003 * sr), Math.floor((e - s) / 2))
  const channels = []
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch)
    channels.push(data.slice(s, e))
    for (let i = 0; i < ramp; i++) {
      data[s + i] *= 1 - (i + 1) / ramp
      data[e - 1 - i] *= 1 - (i + 1) / ramp
    }
    data.fill(0, s + ramp, e - ramp)
  }
  return { buffer: out, removed: { at: s, channels } }
}

// silenceRegion 으로 지운 샘플을 되살린 새 버퍼를 반환
export function restoreRegion(ctx, buffer, removed) {
  const out = sliceBuffer(ctx, buffer, 0, buffer.duration + 1)
  removed.channels.forEach((data, ch) => out.getChannelData(ch).set(data, removed.at))
  return out
}

// 구간을 자른 뒤 볼륨·페이드를 적용한 새 버퍼를 반환.
// opts: { start, end, volume=1, fadeIn=0, fadeOut=0 } (초 단위)
export function renderRegion(ctx, buffer, opts) {
  const { start, end, volume = 1, fadeIn = 0, fadeOut = 0 } = opts
  const out = sliceBuffer(ctx, buffer, start, end)
  const sr = out.sampleRate
  const len = out.length
  const fiN = Math.min(len, Math.max(0, Math.floor(fadeIn * sr)))
  const foN = Math.min(len, Math.max(0, Math.floor(fadeOut * sr)))
  for (let ch = 0; ch < out.numberOfChannels; ch++) {
    const data = out.getChannelData(ch)
    for (let i = 0; i < len; i++) {
      let g = volume
      if (fiN > 0 && i < fiN) g *= i / fiN // 페이드 인 (선형)
      if (foN > 0 && i >= len - foN) g *= (len - i) / foN // 페이드 아웃
      data[i] *= g
    }
  }
  return out
}

// 여러 버퍼를 각자의 시작 위치(offset, 초)에 얹어 믹스.
// items: [{ buffer, offset }] · 길이는 가장 늦게 끝나는 트랙 기준.
// normalize: 합산 결과가 ±1을 넘으면 전체를 줄여 클리핑(찢어짐)을 방지.
export function mixBuffersAt(ctx, items, { normalize = true } = {}) {
  const list = items.filter((it) => it && it.buffer)
  if (!list.length) return null
  const sr = list[0].buffer.sampleRate
  const numCh = Math.max(...list.map((it) => it.buffer.numberOfChannels))
  const totalLen = Math.max(
    ...list.map((it) => Math.floor(Math.max(0, it.offset || 0) * sr) + it.buffer.length),
  )
  const out = ctx.createBuffer(numCh, Math.max(1, totalLen), sr)
  let peak = 0
  for (let ch = 0; ch < numCh; ch++) {
    const od = out.getChannelData(ch)
    for (const it of list) {
      const b = it.buffer
      const srcCh = ch < b.numberOfChannels ? ch : 0
      const sd = b.getChannelData(srcCh)
      const at = Math.floor(Math.max(0, it.offset || 0) * sr)
      for (let i = 0; i < sd.length; i++) od[at + i] += sd[i]
    }
    for (let i = 0; i < od.length; i++) {
      const a = Math.abs(od[i])
      if (a > peak) peak = a
    }
  }
  if (normalize && peak > 1) {
    const scale = 1 / peak
    for (let ch = 0; ch < numCh; ch++) {
      const od = out.getChannelData(ch)
      for (let i = 0; i < od.length; i++) od[i] *= scale
    }
  }
  return out
}

// 여러 버퍼를 순서대로 이어붙임. 모노/스테레오가 섞여 있으면 최대 채널 수에 맞춤.
export function concatBuffers(ctx, buffers) {
  const list = buffers.filter(Boolean)
  if (!list.length) return null
  const numCh = Math.max(...list.map((b) => b.numberOfChannels))
  const sr = list[0].sampleRate
  const totalLen = list.reduce((sum, b) => sum + b.length, 0)
  const out = ctx.createBuffer(numCh, Math.max(1, totalLen), sr)
  let offset = 0
  for (const b of list) {
    for (let ch = 0; ch < numCh; ch++) {
      // 모노 소스를 다채널 출력에 넣을 땐 0번 채널을 복제
      const srcCh = ch < b.numberOfChannels ? ch : 0
      out.getChannelData(ch).set(b.getChannelData(srcCh), offset)
    }
    offset += b.length
  }
  return out
}

// 여러 버퍼를 크로스페이드로 이어붙임.
// 이음새마다 fade(초)만큼 앞 곡 끝과 뒤 곡 앞을 겹치고, 등파워(sin/cos) 곡선으로
// 서로 교차시켜 볼륨이 꺼지지 않고 자연스럽게 넘어가게 한다. fade가 0이면 단순 이어붙이기.
// normalize: 겹치는 순간 합이 ±1을 넘으면 전체를 줄여 클리핑을 방지.
export function crossfadeBuffers(ctx, buffers, fade = 0, { normalize = true } = {}) {
  const list = buffers.filter(Boolean)
  if (!list.length) return null
  if (list.length === 1 || fade <= 0) return concatBuffers(ctx, list)

  const sr = list[0].sampleRate
  const numCh = Math.max(...list.map((b) => b.numberOfChannels))
  const fadeN = Math.max(0, Math.floor(fade * sr))

  // 이음새별 겹침 길이 — 어느 쪽 클립도 절반 넘게 먹지 않도록 제한
  const overlaps = []
  for (let i = 1; i < list.length; i++) {
    overlaps.push(
      Math.max(0, Math.min(fadeN, Math.floor(list[i - 1].length / 2), Math.floor(list[i].length / 2))),
    )
  }

  const totalLen =
    list.reduce((sum, b) => sum + b.length, 0) - overlaps.reduce((sum, n) => sum + n, 0)
  const out = ctx.createBuffer(numCh, Math.max(1, totalLen), sr)

  // 각 클립이 시작하는 샘플 위치
  const starts = []
  let pos = 0
  for (let i = 0; i < list.length; i++) {
    if (i > 0) pos -= overlaps[i - 1]
    starts.push(pos)
    pos += list[i].length
  }

  for (let ch = 0; ch < numCh; ch++) {
    const od = out.getChannelData(ch)
    for (let i = 0; i < list.length; i++) {
      const b = list[i]
      const sd = b.getChannelData(ch < b.numberOfChannels ? ch : 0)
      const at = starts[i]
      const fin = i > 0 ? overlaps[i - 1] : 0 // 앞쪽 크로스페이드 인
      const fout = i < list.length - 1 ? overlaps[i] : 0 // 뒤쪽 크로스페이드 아웃
      const foStart = sd.length - fout
      for (let j = 0; j < sd.length; j++) {
        let g = 1
        if (fin > 0 && j < fin) g *= Math.sin((j / fin) * (Math.PI / 2))
        if (fout > 0 && j >= foStart) g *= Math.cos(((j - foStart) / fout) * (Math.PI / 2))
        od[at + j] += sd[j] * g
      }
    }
  }

  if (normalize) {
    let peak = 0
    for (let ch = 0; ch < numCh; ch++) {
      const od = out.getChannelData(ch)
      for (let i = 0; i < od.length; i++) {
        const a = Math.abs(od[i])
        if (a > peak) peak = a
      }
    }
    if (peak > 1) {
      const scale = 1 / peak
      for (let ch = 0; ch < numCh; ch++) {
        const od = out.getChannelData(ch)
        for (let i = 0; i < od.length; i++) od[i] *= scale
      }
    }
  }
  return out
}

// AudioBuffer → 16bit PCM WAV Blob
export function encodeWav(buffer) {
  const numCh = buffer.numberOfChannels
  const sr = buffer.sampleRate
  const len = buffer.length
  const blockAlign = numCh * 2
  const dataSize = len * blockAlign
  const ab = new ArrayBuffer(44 + dataSize)
  const view = new DataView(ab)
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, numCh, true)
  view.setUint32(24, sr, true)
  view.setUint32(28, sr * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  const channels = []
  for (let ch = 0; ch < numCh; ch++) channels.push(buffer.getChannelData(ch))
  let offset = 44
  for (let i = 0; i < len; i++) {
    for (let ch = 0; ch < numCh; ch++) {
      let s = Math.max(-1, Math.min(1, channels[ch][i]))
      s = s < 0 ? s * 0x8000 : s * 0x7fff
      view.setInt16(offset, s, true)
      offset += 2
    }
  }
  return new Blob([view], { type: 'audio/wav' })
}

// Float32 샘플 → Int16Array
function floatToInt16(input) {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]))
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return out
}

// AudioBuffer → MP3 Blob (lamejs). kbps: 128 / 192 / 320 등
export async function encodeMp3(buffer, kbps = 192) {
  const { Mp3Encoder } = await import('@breezystack/lamejs')
  const numCh = Math.min(2, buffer.numberOfChannels)
  const sr = buffer.sampleRate
  const enc = new Mp3Encoder(numCh, sr, kbps)
  const left = floatToInt16(buffer.getChannelData(0))
  const right = numCh > 1 ? floatToInt16(buffer.getChannelData(1)) : null
  const blockSize = 1152
  const chunks = []
  for (let i = 0; i < left.length; i += blockSize) {
    const l = left.subarray(i, i + blockSize)
    const buf = right
      ? enc.encodeBuffer(l, right.subarray(i, i + blockSize))
      : enc.encodeBuffer(l)
    if (buf.length) chunks.push(new Uint8Array(buf))
  }
  const end = enc.flush()
  if (end.length) chunks.push(new Uint8Array(end))
  return new Blob(chunks, { type: 'audio/mpeg' })
}

// hex 색상에 알파 적용
export function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '')
  const r = parseInt(h.substring(0, 2), 16)
  const g = parseInt(h.substring(2, 4), 16)
  const b = parseInt(h.substring(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

// Blob 다운로드 트리거
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}
