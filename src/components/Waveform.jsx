import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icon.jsx'
import { computePeaks, hexToRgba, round3, clamp, formatTime } from '../lib/audio.js'

const MINI_H = 34 // 전체보기(미니맵) 높이
const DRAG_MIN = 4 // 이보다 짧게 끌면 클릭으로 취급

const NICE_STEPS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600,
]
const niceStep = (span) => NICE_STEPS.find((s) => s >= span / 6) ?? Math.ceil(span / 6 / 60) * 60

// 파형 표시 + 확대(드래그/휠) + 클릭한 위치부터 재생.
// 구간(start~end)은 위쪽 띠의 화살표 핸들, 또는 바깥의 숫자 입력·시작으로/끝으로 버튼으로 정한다.
export default function Waveform({
  buffer,
  start,
  end,
  onSeek,
  onSelect,
  playhead = null,
  cursor = null,
  accent = '#8b5cf6',
  showSelection = true,
  height = 92,
}) {
  const wrapRef = useRef(null)
  const canvasRef = useRef(null)
  const miniRef = useRef(null)
  const dragRef = useRef(null)
  const [width, setWidth] = useState(640)
  const [band, setBand] = useState(null) // 드래그로 그리는 확대 예정 구간 { on, from, to }
  const duration = buffer.duration
  // 샘플 16개 정도까지 확대 허용
  const minSpan = Math.max(0.001, 16 / buffer.sampleRate)

  const [view, setView] = useState({ s: 0, e: duration })
  // 구간 지우기로 버퍼만 바뀌고 길이가 같으면 보던 배율을 유지한다
  useEffect(() => setView({ s: 0, e: duration }), [duration])

  const vs = view.s
  const ve = view.e
  const span = Math.max(minSpan, ve - vs)
  const zoomed = span < duration - 1e-6
  const selectable = showSelection && !!onSelect // 화살표 핸들로 구간을 정할 수 있는지

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0].contentRect.width)
      if (w > 0) setWidth(w)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // ---------- 보기 구간(줌) 제어 ----------
  const setSpanAround = useCallback(
    (nextSpan, focus) => {
      const ns = clamp(nextSpan, minSpan, duration)
      const ratio = clamp((focus - vs) / span, 0, 1)
      const s = clamp(focus - ratio * ns, 0, Math.max(0, duration - ns))
      setView({ s: round3(s), e: round3(s + ns) })
    },
    [duration, minSpan, span, vs],
  )
  const zoomBy = (factor) => setSpanAround(span / factor, vs + span / 2)
  const zoomToFull = () => setView({ s: 0, e: duration })
  const zoomToSelection = () => {
    const len = Math.max(minSpan, end - start)
    const pad = len * 0.08
    const s = clamp(start - pad, 0, duration)
    setView({ s: round3(s), e: round3(clamp(end + pad, s + minSpan, duration)) })
  }

  // 휠 확대/축소 (React onWheel 은 passive 라 preventDefault 가 안 먹어 직접 등록)
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const focus = vs + (clamp(e.clientX - rect.left, 0, rect.width) / rect.width) * span
      setSpanAround(span * (e.deltaY > 0 ? 1.25 : 0.8), focus)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [span, vs, setSpanAround])

  // ---------- 그리기 ----------
  const peaks = useMemo(
    () => computePeaks(buffer, Math.max(1, width), vs, ve),
    [buffer, width, vs, ve],
  )
  const miniPeaks = useMemo(
    () => computePeaks(buffer, Math.max(1, width), 0, duration),
    [buffer, width, duration],
  )

  const prep = (canvas, h) => {
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = h * dpr
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, h)
    return ctx
  }

  // 본 파형
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = prep(canvas, height)
    const mid = height / 2
    const amp = mid - 4
    const xOf = (t) => ((t - vs) / span) * width
    const sx = xOf(start)
    const ex = xOf(end)

    // 시간 눈금 — 확대할수록 촘촘한 단위로 바뀐다
    const step = niceStep(span)
    ctx.font = '10px ui-monospace, monospace'
    for (let t = Math.ceil(vs / step) * step; t <= ve; t += step) {
      const x = Math.round(xOf(t)) + 0.5
      ctx.fillStyle = 'rgba(140,140,165,0.18)'
      ctx.fillRect(x, 0, 1, height)
      ctx.fillStyle = 'rgba(140,140,165,0.7)'
      ctx.fillText(formatTime(t), x + 4, 11)
    }

    // 파형 (선택 구간은 accent, 바깥은 흐리게)
    const { min, max } = peaks
    for (let i = 0; i < width; i++) {
      const y1 = mid - max[i] * amp
      const y2 = mid - min[i] * amp
      ctx.fillStyle = !showSelection || (i >= sx && i <= ex) ? accent : 'rgba(140,140,165,0.32)'
      ctx.fillRect(i, y1, 1, Math.max(1, y2 - y1))
    }

    // 0 기준선 — 확대했을 때 파형 모양을 읽기 쉽게
    ctx.fillStyle = 'rgba(140,140,165,0.35)'
    ctx.fillRect(0, mid, width, 1)

    if (showSelection) {
      ctx.fillStyle = hexToRgba(accent, 0.13)
      ctx.fillRect(sx, 0, ex - sx, height)
      ctx.fillStyle = accent
      ctx.fillRect(sx - 1, 0, 2, height)
      ctx.fillRect(ex - 1, 0, 2, height)
    }

    // 확대 예정 구간(드래그 중)
    if (band?.on === 'main') {
      const a = xOf(Math.min(band.from, band.to))
      const b = xOf(Math.max(band.from, band.to))
      ctx.fillStyle = 'rgba(255,255,255,0.16)'
      ctx.fillRect(a, 0, b - a, height)
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'
      ctx.strokeRect(a + 0.5, 0.5, Math.max(1, b - a - 1), height - 1)
    }

    // 마지막으로 클릭한 위치
    if (cursor != null && cursor >= vs && cursor <= ve) {
      const x = xOf(cursor)
      ctx.fillStyle = hexToRgba(accent, 0.85)
      ctx.fillRect(x - 0.5, 0, 1, height)
      ctx.beginPath()
      ctx.moveTo(x - 4, height)
      ctx.lineTo(x + 4, height)
      ctx.lineTo(x, height - 6)
      ctx.fill()
    }

    if (playhead != null && playhead >= vs && playhead <= ve) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(xOf(playhead) - 0.75, 0, 1.5, height)
    }
  }, [peaks, width, height, start, end, playhead, cursor, accent, showSelection, vs, ve, span, band])

  // 전체보기(미니맵)
  useEffect(() => {
    const canvas = miniRef.current
    if (!canvas || !duration) return
    const ctx = prep(canvas, MINI_H)
    const mid = MINI_H / 2
    const amp = mid - 2
    const { min, max } = miniPeaks
    ctx.fillStyle = 'rgba(140,140,165,0.45)'
    for (let i = 0; i < width; i++) {
      const y1 = mid - max[i] * amp
      const y2 = mid - min[i] * amp
      ctx.fillRect(i, y1, 1, Math.max(1, y2 - y1))
    }

    if (showSelection) {
      const ssx = (start / duration) * width
      const sex = (end / duration) * width
      ctx.fillStyle = hexToRgba(accent, 0.22)
      ctx.fillRect(ssx, 0, sex - ssx, MINI_H)
      if (selectable) {
        // 화살표 핸들이 가리키는 시작·끝 선
        ctx.fillStyle = accent
        ctx.fillRect(ssx - 1, 0, 2, MINI_H)
        ctx.fillRect(sex - 1, 0, 2, MINI_H)
      }
    }

    // 현재 보기 창 — 바깥은 어둡게, 창은 테두리로 강조
    const a = (vs / duration) * width
    const b = (ve / duration) * width
    ctx.fillStyle = 'rgba(0,0,0,0.34)'
    ctx.fillRect(0, 0, a, MINI_H)
    ctx.fillRect(b, 0, width - b, MINI_H)
    ctx.strokeStyle = accent
    ctx.lineWidth = 1.5
    ctx.strokeRect(a + 0.75, 0.75, Math.max(2, b - a - 1.5), MINI_H - 1.5)

    if (band?.on === 'mini') {
      const f = (Math.min(band.from, band.to) / duration) * width
      const t = (Math.max(band.from, band.to) / duration) * width
      ctx.fillStyle = 'rgba(255,255,255,0.2)'
      ctx.fillRect(f, 0, t - f, MINI_H)
    }
    if (playhead != null) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect((playhead / duration) * width - 0.5, 0, 1, MINI_H)
    }
  }, [miniPeaks, width, duration, start, end, vs, ve, accent, showSelection, selectable, band, playhead])

  // ---------- 포인터 ----------
  const xToTime = (el, clientX, from, to) => {
    const rect = el.getBoundingClientRect()
    const x = clamp(clientX - rect.left, 0, rect.width)
    return round3(from + (x / rect.width) * (to - from))
  }

  // 파형: 드래그 = 그 구간으로 확대 · Shift+드래그 = 좌우 이동 · 클릭 = 그 위치부터 재생
  function onPointerDown(e) {
    const el = canvasRef.current
    el.setPointerCapture(e.pointerId)
    dragRef.current = {
      x0: e.clientX,
      from: xToTime(el, e.clientX, vs, ve),
      pan: e.shiftKey,
      s0: vs,
      moved: false,
    }
  }

  function onPointerMove(e) {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.abs(e.clientX - d.x0) < DRAG_MIN) return
    d.moved = true
    const rect = canvasRef.current.getBoundingClientRect()
    if (d.pan) {
      const s = clamp(d.s0 - ((e.clientX - d.x0) / rect.width) * span, 0, Math.max(0, duration - span))
      setView({ s: round3(s), e: round3(s + span) })
      return
    }
    setBand({ on: 'main', from: d.from, to: xToTime(canvasRef.current, e.clientX, vs, ve) })
  }

  function onPointerUp(e) {
    const d = dragRef.current
    dragRef.current = null
    try {
      canvasRef.current.releasePointerCapture(e.pointerId)
    } catch {}
    if (!d) return
    if (!d.moved) {
      if (e.type !== 'pointercancel') onSeek?.(d.from)
    }
    else if (!d.pan && band) {
      const a = Math.min(band.from, band.to)
      const b = Math.max(band.from, band.to)
      setView({ s: round3(a), e: round3(Math.max(a + minSpan, b)) })
    }
    setBand(null)
  }

  // 화살표 핸들: 끌거나 방향키로 시작·끝을 각각 조정한다 (서로 넘어가지는 않는다)
  const moveHandle = (which, t) => {
    if (which === 'start') onSelect(clamp(t, 0, end), end)
    else onSelect(start, clamp(t, start, duration))
  }
  function onHandleDown(e, which) {
    e.preventDefault()
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    // 잡은 지점과 실제 값의 차이를 기억해 잡는 순간 튀지 않게 한다
    dragRef.current = { handle: which, x0: e.clientX, t0: which === 'start' ? start : end }
  }
  function onHandleMove(e) {
    const d = dragRef.current
    if (!d?.handle) return
    const w = miniRef.current.getBoundingClientRect().width
    moveHandle(d.handle, d.t0 + ((e.clientX - d.x0) / w) * duration)
  }
  function onHandleUp() {
    dragRef.current = null
  }
  function onHandleKey(e, which) {
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!dir) return
    e.preventDefault()
    moveHandle(which, (which === 'start' ? start : end) + dir * (e.shiftKey ? 1 : 0.01))
  }

  // 위쪽 띠(전체 보기): 클릭 = 그 위치부터 재생 · 드래그 = 확대 (보기 창 안쪽을 끌면 좌우 이동)
  function onMiniDown(e) {
    const el = miniRef.current
    const rect = el.getBoundingClientRect()
    const t = xToTime(el, e.clientX, 0, duration)
    el.setPointerCapture(e.pointerId)
    dragRef.current = {
      mini: zoomed && t > vs && t < ve ? 'pan' : 'zoom',
      x0: e.clientX,
      from: t,
      s0: vs,
      w: rect.width,
      moved: false,
    }
  }

  function onMiniMove(e) {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.abs(e.clientX - d.x0) < DRAG_MIN) return
    d.moved = true
    if (d.mini === 'pan') {
      const s = clamp(d.s0 + ((e.clientX - d.x0) / d.w) * duration, 0, Math.max(0, duration - span))
      setView({ s: round3(s), e: round3(s + span) })
    } else {
      setBand({ on: 'mini', from: d.from, to: xToTime(miniRef.current, e.clientX, 0, duration) })
    }
  }

  function onMiniUp(e) {
    const d = dragRef.current
    dragRef.current = null
    try {
      miniRef.current.releasePointerCapture(e.pointerId)
    } catch {}
    if (!d) return
    if (!d.moved) {
      if (e.type !== 'pointercancel') {
        // 확대해서 안 보이던 곳을 클릭했으면 지금 배율 그대로 그 지점으로 보기를 옮긴다
        if (d.from < vs || d.from > ve) {
          const s = clamp(d.from - span / 2, 0, Math.max(0, duration - span))
          setView({ s: round3(s), e: round3(s + span) })
        }
        onSeek?.(d.from)
      }
    } else if (d.mini === 'zoom' && band) {
      const a = Math.min(band.from, band.to)
      const b = Math.max(band.from, band.to)
      setView({ s: round3(a), e: round3(Math.max(a + minSpan, b)) })
    }
    setBand(null)
  }

  return (
    <div className="wave-block">
      <div className="wave-tools">
        <div className="wave-zoom">
          <button className="mini-btn" onClick={() => zoomBy(0.5)} disabled={!zoomed} aria-label="축소">
            <Icon name="zoomOut" size={16} />
          </button>
          <button
            className="mini-btn"
            onClick={() => zoomBy(2)}
            disabled={span <= minSpan}
            aria-label="확대"
          >
            <Icon name="zoomIn" size={16} />
          </button>
          <button className="mini-btn" onClick={zoomToFull} disabled={!zoomed} aria-label="전체 보기">
            <Icon name="zoomFit" size={16} />
          </button>
          {showSelection && (
            <button className="btn ghost tiny" onClick={zoomToSelection} disabled={end - start <= 0}>
              선택 구간 확대
            </button>
          )}
        </div>
        <span className={`wave-time ${playhead != null ? 'is-playing' : ''}`}>
          {playhead != null && <Icon name="play" size={11} />}
          {formatTime(playhead ?? cursor ?? 0)}
          <em>/ {formatTime(duration)}</em>
        </span>
        <span className="wave-range">
          {zoomed ? (
            <>
              보기 {formatTime(vs)} ~ {formatTime(ve)} · <b>×{(duration / span).toFixed(1)}</b>
            </>
          ) : (
            <>전체 {formatTime(duration)}</>
          )}
        </span>
      </div>

      {selectable && (
        <div className="wave-rail">
          {[
            ['start', '시작', start],
            ['end', '끝', end],
          ].map(([which, label, value]) => (
            <div
              key={which}
              className={`wave-handle is-${which}`}
              style={{ left: `${(value / duration) * 100}%` }}
              role="slider"
              tabIndex={0}
              aria-label={`구간 ${label}`}
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={value}
              aria-valuetext={formatTime(value)}
              title={`구간 ${label} ${formatTime(value)} — 좌우로 끌어서 조정`}
              onPointerDown={(e) => onHandleDown(e, which)}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
              onPointerCancel={onHandleUp}
              onKeyDown={(e) => onHandleKey(e, which)}
            >
              <svg viewBox="0 0 18 20" width="18" height="20" aria-hidden="true">
                <path d={which === 'start' ? 'M3 1h15v19L1 10V3a2 2 0 0 1 2-2Z' : 'M15 1H0v19l17-10V3a2 2 0 0 0-2-2Z'} />
              </svg>
            </div>
          ))}
        </div>
      )}
      <div className="wave-mini" style={{ height: MINI_H }}>
        <canvas
          ref={miniRef}
          style={{
            width: '100%',
            height: '100%',
            cursor: 'pointer',
            touchAction: 'none',
          }}
          onPointerDown={onMiniDown}
          onPointerMove={onMiniMove}
          onPointerUp={onMiniUp}
          onPointerCancel={onMiniUp}
          title="클릭하면 그 위치부터 재생 · 드래그하면 확대 (보기 창 안쪽을 끌면 좌우 이동)"
        />
      </div>

      <div ref={wrapRef} className="wave" style={{ height }}>
        <canvas
          ref={canvasRef}
          style={{ width: '100%', height: '100%', cursor: 'pointer', touchAction: 'none' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={zoomToFull}
        />
      </div>

      <p className="wave-hint">
        {selectable && (
          <>
            띠 위의 <b>화살표</b>를 끌어 구간의 시작·끝 지정 ·{' '}
          </>
        )}
        파형을 <b>클릭</b>하면 그 위치부터 재생(재생 중에도 바로 이동) · <b>드래그</b>는 확대 · <b>휠</b> 확대/축소 ·{' '}
        <b>Shift+드래그</b> 좌우 이동 · <b>더블클릭</b> 전체 보기
      </p>
    </div>
  )
}
