import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../components/Icon.jsx'
import Waveform from '../components/Waveform.jsx'
import MixTimeline from '../components/MixTimeline.jsx'
import { useTheme } from '../theme.jsx'
import {
  renderRegion,
  silenceRegion,
  restoreRegion,
  concatBuffers,
  crossfadeBuffers,
  mixBuffersAt,
  encodeWav,
  encodeMp3,
  downloadBlob,
  formatTime,
  round3,
  clamp,
} from '../lib/audio.js'

const ACCENTS = ['#22c55e', '#6366f1', '#ec4899', '#f59e0b', '#0ea5e9', '#8b5cf6', '#ef4444']
const stripExt = (name) => name.replace(/\.[^.]+$/, '')

export default function AudioEditor() {
  const { theme, setTheme } = useTheme()
  const ctxRef = useRef(null)
  const srcRef = useRef(null)
  const rafRef = useRef(0)
  const playOptRef = useRef(null) // 지금 재생 중인 옵션 (버퍼 교체 후 이어 재생용)
  const idRef = useRef(0)
  const inputRef = useRef(null)

  const [tracks, setTracks] = useState([])
  const [result, setResult] = useState(null) // { buffer, base }
  const [useSelection, setUseSelection] = useState(true)
  const [crossfade, setCrossfade] = useState(0) // 이어붙일 때 이음새 겹침(초)
  const [format, setFormat] = useState('mp3') // 'mp3' | 'wav'
  const [bitrate, setBitrate] = useState(192)
  const [busy, setBusy] = useState(null)
  const [dragOver, setDragOver] = useState(false)
  const [playing, setPlaying] = useState(null) // 재생 중 id (또는 'result')
  const [pos, setPos] = useState(0)
  const [resultCursor, setResultCursor] = useState(0) // 결과 파형에서 클릭한 위치

  const getCtx = () => {
    if (!ctxRef.current) {
      const AC = window.AudioContext || window.webkitAudioContext
      ctxRef.current = new AC()
    }
    return ctxRef.current
  }

  useEffect(() => () => stop(), [])

  // ---------- 재생 (볼륨/페이드 반영) ----------
  function stop() {
    if (srcRef.current) {
      try {
        srcRef.current.onended = null
        srcRef.current.stop()
      } catch {}
      try {
        srcRef.current.disconnect()
      } catch {}
      srcRef.current = null
    }
    cancelAnimationFrame(rafRef.current)
    setPlaying(null)
  }

  function play(id, opt) {
    const { buffer, start = 0, end = null, volume = 1, fadeIn = 0, fadeOut = 0 } = opt
    const ctx = getCtx()
    ctx.resume?.()
    stop()
    const src = ctx.createBufferSource()
    src.buffer = buffer
    const gain = ctx.createGain()
    src.connect(gain)
    gain.connect(ctx.destination)

    const realEnd = end == null ? buffer.duration : end
    const dur = Math.max(0.01, realEnd - start)
    const now = ctx.currentTime
    const fi = clamp(fadeIn, 0, dur)
    const fo = clamp(fadeOut, 0, dur)
    const g = gain.gain
    g.cancelScheduledValues(now)
    if (fi > 0) {
      g.setValueAtTime(0.0001, now)
      g.linearRampToValueAtTime(volume, now + fi)
    } else {
      g.setValueAtTime(volume, now)
    }
    if (fo > 0) {
      g.setValueAtTime(volume, now + Math.max(0, dur - fo))
      g.linearRampToValueAtTime(0.0001, now + dur)
    }

    src.start(0, start, dur)
    srcRef.current = src
    playOptRef.current = opt
    setPlaying(id)
    setPos(start)
    src.onended = () => stop()
    const t0 = ctx.currentTime
    const tick = () => {
      const el = ctx.currentTime - t0
      setPos(start + el)
      if (el < dur) rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }

  const trackOpts = (t) => ({
    buffer: t.buffer,
    start: t.start,
    end: t.end,
    volume: t.volume,
    fadeIn: t.fadeIn,
    fadeOut: t.fadeOut,
  })

  function toggleTrackPlay(t) {
    if (playing === t.id) stop()
    else play(t.id, trackOpts(t))
  }

  // 파형에서 클릭한 위치부터 재생. 선택 구간 안이면 구간 끝에서, 밖이면 곡 끝에서 멈춘다.
  function seekTrack(t, time) {
    const from = clamp(round3(time), 0, t.buffer.duration)
    patch(t.id, { cursor: from })
    const inSel = from >= t.start && from < t.end
    const to = inSel ? t.end : t.buffer.duration
    if (to - from < 0.02) {
      stop()
      return
    }
    play(t.id, {
      buffer: t.buffer,
      start: from,
      end: to,
      volume: t.volume,
      fadeIn: from <= t.start + 0.001 ? t.fadeIn : 0,
      fadeOut: inSel ? t.fadeOut : 0,
    })
  }

  function seekResult(time) {
    const from = clamp(round3(time), 0, result.buffer.duration)
    setResultCursor(from)
    if (result.buffer.duration - from < 0.02) {
      stop()
      return
    }
    play('result', { buffer: result.buffer, start: from, end: result.buffer.duration })
  }

  // ---------- 파일 추가 ----------
  async function addFiles(fileList) {
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(f.name),
    )
    if (!files.length) return
    setBusy('오디오 디코딩 중…')
    const ctx = getCtx()
    const added = []
    for (const f of files) {
      try {
        const arr = await f.arrayBuffer()
        const buffer = await ctx.decodeAudioData(arr)
        added.push({
          id: ++idRef.current,
          name: f.name,
          buffer,
          start: 0,
          end: round3(buffer.duration),
          volume: 1,
          fadeIn: 0,
          fadeOut: 0,
          offset: 0,
          cursor: 0,
          erased: [], // 지운 구간 기록 (되돌리기용)
          accent: ACCENTS[idRef.current % ACCENTS.length],
        })
      } catch (err) {
        console.error(err)
        alert(`'${f.name}' 을(를) 읽지 못했어요. 지원하지 않는 형식일 수 있어요.`)
      }
    }
    setTracks((t) => [...t, ...added])
    setBusy(null)
  }

  function onDrop(e) {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
  }

  // ---------- 트랙 조작 ----------
  const patch = (id, fields) =>
    setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...fields } : t)))

  // 위쪽 띠의 화살표 핸들로 구간 지정
  const setSelection = (t, s, e) =>
    patch(t.id, {
      start: round3(clamp(s, 0, t.buffer.duration)),
      end: round3(clamp(e, 0, t.buffer.duration)),
    })
  const setStart = (id, v, t) => patch(id, { start: clamp(round3(v || 0), 0, t.end) })
  const setEnd = (id, v, t) => patch(id, { end: clamp(round3(v || 0), t.start, t.buffer.duration) })
  const setLen = (t, v) =>
    patch(t.id, { end: clamp(round3(t.start + (v || 0)), t.start, t.buffer.duration) })
  const resetSel = (t) => patch(t.id, { start: 0, end: round3(t.buffer.duration) })

  // 재생/클릭 위치를 구간 시작(끝)으로 찍기 — 반대쪽 끝은 뒤집히지 않게 같이 민다
  const markIn = (t, v) => {
    const m = clamp(round3(v), 0, t.buffer.duration)
    patch(t.id, { start: m, end: Math.max(t.end, m) })
  }
  const markOut = (t, v) => {
    const m = clamp(round3(v), 0, t.buffer.duration)
    patch(t.id, { start: Math.min(t.start, m), end: m })
  }

  // 구간 지우기 — 길이는 그대로 두고 소리만 없앤다
  const isWhole = (t) => t.start <= 0.001 && t.end >= t.buffer.duration - 0.001
  function swapBuffer(t, buffer, fields) {
    patch(t.id, { buffer, ...fields })
    // 재생 중이면 바뀐 소리로 그 자리에서 이어 재생
    if (playing === t.id) {
      const opt = playOptRef.current
      const end = opt.end ?? buffer.duration
      if (end - pos > 0.02) play(t.id, { ...opt, buffer, start: pos, end, fadeIn: 0 })
    }
  }
  function eraseSel(t) {
    const { buffer, removed } = silenceRegion(getCtx(), t.buffer, t.start, t.end)
    // 지운 뒤 바로 저장·합치기 하면 곡 전체가 나가도록 선택을 전체로 되돌린다
    swapBuffer(t, buffer, {
      erased: [...t.erased, { removed, start: t.start, end: t.end }],
      start: 0,
      end: round3(buffer.duration),
    })
  }
  function undoErase(t) {
    const last = t.erased[t.erased.length - 1]
    if (!last) return
    swapBuffer(t, restoreRegion(getCtx(), t.buffer, last.removed), {
      erased: t.erased.slice(0, -1),
      start: last.start,
      end: last.end,
    })
  }
  const setFade = (id, key, v, selLen) => patch(id, { [key]: clamp(round3(v || 0), 0, selLen) })

  function removeTrack(id) {
    if (playing === id) stop()
    setTracks((ts) => ts.filter((t) => t.id !== id))
  }
  function moveTrack(id, dir) {
    setTracks((ts) => {
      const i = ts.findIndex((t) => t.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= ts.length) return ts
      const copy = ts.slice()
      ;[copy[i], copy[j]] = [copy[j], copy[i]]
      return copy
    })
  }

  // ---------- 내보내기 ----------
  function renderTrackBuffer(t, whole) {
    return renderRegion(getCtx(), t.buffer, {
      start: whole ? 0 : t.start,
      end: whole ? t.buffer.duration : t.end,
      volume: t.volume,
      fadeIn: t.fadeIn,
      fadeOut: t.fadeOut,
    })
  }

  async function exportBuffer(buffer, base) {
    if (format === 'mp3') {
      setBusy('MP3 인코딩 중…')
      await new Promise((r) => setTimeout(r, 30))
      downloadBlob(await encodeMp3(buffer, bitrate), `${base}.mp3`)
      setBusy(null)
    } else {
      downloadBlob(encodeWav(buffer), `${base}.wav`)
    }
  }

  function cutTrack(t) {
    exportBuffer(renderTrackBuffer(t, false), `${stripExt(t.name)}_${t.start.toFixed(3)}-${t.end.toFixed(3)}`)
  }
  // 결과가 새로 만들어지면 이전 결과 재생은 멈춘다
  useEffect(() => {
    setResultCursor(0)
    if (playing === 'result') stop()
  }, [result])

  function sendToResult(t) {
    setResult({ buffer: renderTrackBuffer(t, false), base: `${stripExt(t.name)}_cut` })
  }

  async function combine(mode) {
    if (tracks.length < 2) return
    const cf = Math.min(crossfade, maxCrossfade) // 선택 구간이 짧아졌으면 그만큼만 겹친다
    setBusy(mode === 'mix' ? '겹치는 중…' : '이어붙이는 중…')
    await new Promise((r) => setTimeout(r, 30))
    const ctx = getCtx()
    let out
    if (mode === 'mix') {
      const items = tracks.map((t) => ({ buffer: renderTrackBuffer(t, !useSelection), offset: t.offset }))
      out = mixBuffersAt(ctx, items)
    } else {
      const parts = tracks.map((t) => renderTrackBuffer(t, !useSelection))
      out = cf > 0 ? crossfadeBuffers(ctx, parts, cf) : concatBuffers(ctx, parts)
    }
    const tag = mode === 'concat' && cf > 0 ? `_xf${cf}s` : ''
    setResult({
      buffer: out,
      base: `${mode === 'mix' ? 'overlay' : 'merged'}_${tracks.length}tracks${tag}`,
    })
    setBusy(null)
  }

  // 믹스에 들어가는 클립 길이(초)
  const clipLen = (t) => (useSelection ? t.end - t.start : t.buffer.duration)
  const mixDuration = tracks.reduce((m, t) => Math.max(m, t.offset + clipLen(t)), 0)

  // 이어붙인 길이 — 크로스페이드로 겹치는 만큼 짧아진다 (겹침은 짧은 쪽 클립의 절반까지)
  const clipLens = tracks.map(clipLen)
  const seamOverlap = (a, b) => Math.max(0, Math.min(crossfade, a / 2, b / 2))
  const concatDuration =
    clipLens.reduce((s, l) => s + l, 0) -
    clipLens.slice(1).reduce((s, l, i) => s + seamOverlap(clipLens[i], l), 0)
  const maxCrossfade = clipLens.length >= 2 ? Math.min(...clipLens) / 2 : 0

  return (
    <div className="page">
      <div className="bg-orbs" aria-hidden="true">
        <span className="orb orb-1" />
        <span className="orb orb-3" />
      </div>

      <header className="header">
        <Link className="brand" to="/">
          <span className="brand-mark">
            <Icon name="back" size={18} />
          </span>
          <span className="brand-text">
            노래 편집기<em>.audio</em>
          </span>
        </Link>
        <nav className="header-actions">
          <button
            className="icon-btn"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            aria-label="테마 전환"
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={20} />
          </button>
        </nav>
      </header>

      <main className="container editor">
        <div className="editor-head">
          <h1 className="editor-title">
            <span className="gradient-text">노래 편집기</span>
          </h1>
          <p className="editor-sub">
            파일을 올려 구간을 자르고(ms 단위), 볼륨·페이드를 조절하고, 여러 곡을 이어붙이거나 겹쳐서
            MP3·WAV로 저장하세요. 파형은 클릭하면 그 위치부터 재생돼요. 구간은 띠 위의 화살표를 끌거나, 원하는
            위치를 클릭한 뒤 ‘시작으로’·‘끝으로’를 누르거나 숫자로 입력해서 정하고, ‘구간 지우기’로 그 부분의 소리만
            없앨 수 있어요. 모든 처리는 브라우저 안에서만 이뤄집니다.
          </p>
        </div>

        {/* 업로드 */}
        <div
          className={`dropzone ${dragOver ? 'is-over' : ''}`}
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        >
          <Icon name="upload" size={30} />
          <strong>노래 파일을 드래그하거나 클릭해서 추가</strong>
          <span>mp3 · wav · m4a · ogg · flac — 여러 개 한꺼번에 가능</span>
          <input
            ref={inputRef}
            type="file"
            accept="audio/*"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </div>

        {/* 내보내기 형식 */}
        {tracks.length > 0 && (
          <div className="toolbar">
            <span className="toolbar-label">내보내기 형식</span>
            <div className="seg">
              <button className={format === 'mp3' ? 'on' : ''} onClick={() => setFormat('mp3')}>
                MP3
              </button>
              <button className={format === 'wav' ? 'on' : ''} onClick={() => setFormat('wav')}>
                WAV
              </button>
            </div>
            {format === 'mp3' && (
              <label className="bitrate">
                품질
                <select value={bitrate} onChange={(e) => setBitrate(Number(e.target.value))}>
                  <option value={128}>128 kbps</option>
                  <option value={192}>192 kbps</option>
                  <option value={256}>256 kbps</option>
                  <option value={320}>320 kbps</option>
                </select>
              </label>
            )}
          </div>
        )}

        {busy && (
          <div className="busy">
            <span className="spinner" /> {busy}
          </div>
        )}

        {/* 트랙 목록 */}
        {tracks.map((t, i) => {
          const isPlaying = playing === t.id
          const selLen = t.end - t.start
          // 구간을 찍을 기준 위치 — 재생 중이면 재생 헤드, 아니면 마지막으로 클릭한 곳
          const mark = isPlaying ? round3(pos) : t.cursor
          return (
            <div key={t.id} className="track" style={{ '--accent': t.accent }}>
              <div className="track-head">
                <span className="track-no">{i + 1}</span>
                <div className="track-meta">
                  <strong title={t.name}>{t.name}</strong>
                  <span>
                    길이 {formatTime(t.buffer.duration)} ·{' '}
                    {t.buffer.numberOfChannels === 1 ? '모노' : '스테레오'} ·{' '}
                    {(t.buffer.sampleRate / 1000).toFixed(1)}kHz
                  </span>
                </div>
                <div className="track-order">
                  <button className="mini-btn" onClick={() => moveTrack(t.id, -1)} disabled={i === 0} aria-label="위로">
                    <Icon name="up" size={16} />
                  </button>
                  <button
                    className="mini-btn"
                    onClick={() => moveTrack(t.id, 1)}
                    disabled={i === tracks.length - 1}
                    aria-label="아래로"
                  >
                    <Icon name="down" size={16} />
                  </button>
                  <button className="mini-btn danger" onClick={() => removeTrack(t.id)} aria-label="삭제">
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </div>

              <Waveform
                buffer={t.buffer}
                start={t.start}
                end={t.end}
                accent={t.accent}
                playhead={isPlaying ? pos : null}
                cursor={t.cursor}
                onSeek={(time) => seekTrack(t, time)}
                onSelect={(s, e) => setSelection(t, s, e)}
              />

              <div className="track-controls">
                <label className="field">
                  <span>시작 (초)</span>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    max={t.buffer.duration}
                    value={t.start}
                    onChange={(e) => setStart(t.id, parseFloat(e.target.value), t)}
                  />
                </label>
                <label className="field">
                  <span>끝 (초)</span>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    max={t.buffer.duration}
                    value={t.end}
                    onChange={(e) => setEnd(t.id, parseFloat(e.target.value), t)}
                  />
                </label>
                <label className="field">
                  <span>길이 (초)</span>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    max={t.buffer.duration - t.start}
                    value={round3(Math.max(0, selLen))}
                    onChange={(e) => setLen(t, parseFloat(e.target.value))}
                  />
                </label>
                <div className="field mark-field">
                  <span>
                    현재 위치 <b>{formatTime(mark)}</b>
                  </span>
                  <div className="mark-btns">
                    <button className="btn ghost tiny" onClick={() => markIn(t, mark)}>
                      시작으로
                    </button>
                    <button className="btn ghost tiny" onClick={() => markOut(t, mark)}>
                      끝으로
                    </button>
                  </div>
                </div>
                <div className="track-actions">
                  <button className="btn ghost" onClick={() => resetSel(t)}>
                    전체 선택
                  </button>
                  <button
                    className="btn ghost"
                    onClick={() => eraseSel(t)}
                    disabled={selLen <= 0 || isWhole(t)}
                    title={
                      isWhole(t)
                        ? '먼저 시작·끝을 정해 지울 구간을 선택하세요'
                        : '선택 구간의 소리를 없애요 (곡 길이는 그대로)'
                    }
                  >
                    <Icon name="trash" size={16} /> 구간 지우기
                  </button>
                  {t.erased.length > 0 && (
                    <button className="btn ghost" onClick={() => undoErase(t)}>
                      <Icon name="back" size={16} /> 지우기 취소
                    </button>
                  )}
                  <button className="btn ghost" onClick={() => toggleTrackPlay(t)}>
                    <Icon name={isPlaying ? 'pause' : 'play'} size={16} /> {isPlaying ? '정지' : '구간 재생'}
                  </button>
                  <button className="btn ghost" onClick={() => sendToResult(t)}>
                    <Icon name="scissors" size={16} /> 결과로 보내기
                  </button>
                  <button className="btn" onClick={() => cutTrack(t)}>
                    <Icon name="download" size={16} /> 잘라서 저장
                  </button>
                </div>
              </div>

              {/* 볼륨 · 페이드 */}
              <div className="track-fx">
                <label className="fx fx-vol">
                  <span>
                    볼륨 <b>{Math.round(t.volume * 100)}%</b>
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="2"
                    step="0.05"
                    value={t.volume}
                    onChange={(e) => patch(t.id, { volume: Number(e.target.value) })}
                  />
                </label>
                <label className="field">
                  <span>페이드 인 (초)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max={selLen}
                    value={t.fadeIn}
                    onChange={(e) => setFade(t.id, 'fadeIn', parseFloat(e.target.value), selLen)}
                  />
                </label>
                <label className="field">
                  <span>페이드 아웃 (초)</span>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max={selLen}
                    value={t.fadeOut}
                    onChange={(e) => setFade(t.id, 'fadeOut', parseFloat(e.target.value), selLen)}
                  />
                </label>
              </div>
            </div>
          )
        })}

        {/* 합치기 / 겹치기 */}
        {tracks.length >= 2 && (
          <>
            <div className="merge-bar">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={useSelection}
                  onChange={(e) => setUseSelection(e.target.checked)}
                />
                <span>선택 구간만 사용 (해제 시 곡 전체)</span>
              </label>
              <label className="field">
                <span>크로스페이드 (초)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max={round3(maxCrossfade)}
                  value={crossfade}
                  onChange={(e) =>
                    setCrossfade(clamp(round3(parseFloat(e.target.value) || 0), 0, maxCrossfade))
                  }
                  title="0이면 딱 붙여서 이어붙이고, 값을 주면 그만큼 앞뒤 곡을 겹쳐 자연스럽게 넘어갑니다"
                />
              </label>
              <button className="btn ghost big" onClick={() => combine('concat')}>
                <Icon name={crossfade > 0 ? 'crossfade' : 'merge'} size={18} /> 이어붙이기 (
                {formatTime(Math.max(0, concatDuration))})
              </button>
            </div>

            <div className="mix-section">
              <div className="mix-head">
                <h3>
                  <Icon name="layers" size={18} /> 겹치기 — 각 트랙 시작 위치
                </h3>
                <span>블록을 드래그하거나 왼쪽 숫자(초·ms)로 위치를 맞추세요</span>
              </div>
              <MixTimeline
                tracks={tracks}
                clipLen={clipLen}
                offsetOf={(t) => t.offset}
                onOffset={(id, v) => patch(id, { offset: v })}
              />
              <div className="mix-foot">
                <span className="merge-info">
                  믹스 길이 약 <strong>{formatTime(Math.max(0, mixDuration))}</strong>
                </span>
                <button className="btn big" onClick={() => combine('mix')}>
                  <Icon name="layers" size={18} /> 겹쳐서 결과 만들기
                </button>
              </div>
            </div>
          </>
        )}

        {/* 결과 */}
        {result && (
          <div className="result" style={{ '--accent': '#22c55e' }}>
            <div className="result-head">
              <h2>
                <Icon name="wave" size={20} /> 결과
              </h2>
              <span>
                {formatTime(result.buffer.duration)} ·{' '}
                {result.buffer.numberOfChannels === 1 ? '모노' : '스테레오'} ·{' '}
                {format.toUpperCase()}
                {format === 'mp3' ? ` ${bitrate}k` : ''}
              </span>
            </div>
            <Waveform
              buffer={result.buffer}
              start={0}
              end={result.buffer.duration}
              accent="#22c55e"
              showSelection={false}
              playhead={playing === 'result' ? pos : null}
              cursor={resultCursor}
              onSeek={seekResult}
            />
            <div className="result-actions">
              <button
                className="btn ghost"
                onClick={() => (playing === 'result' ? stop() : seekResult(resultCursor))}
              >
                <Icon name={playing === 'result' ? 'pause' : 'play'} size={16} />{' '}
                {playing === 'result' ? '정지' : '재생'}
              </button>
              <button className="btn" onClick={() => exportBuffer(result.buffer, result.base)}>
                <Icon name="download" size={16} /> {format.toUpperCase()} 다운로드
              </button>
            </div>
          </div>
        )}

        {tracks.length === 0 && !busy && (
          <p className="hint">⬆️ 위에 노래를 추가하면 편집을 시작할 수 있어요.</p>
        )}
      </main>
    </div>
  )
}
