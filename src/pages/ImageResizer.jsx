import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from '../components/Icon.jsx'
import { useTheme } from '../theme.jsx'
import { loadImage, fitSize, encodeImage, downloadBlob, formatBytes, clamp } from '../lib/image.js'

const stripExt = (name) => name.replace(/\.[^.]+$/, '')

// 화질 프리셋 — 긴 변 최대 픽셀 + JPEG/WebP 품질
const PRESETS = [
  { key: 'light', label: '가볍게', desc: '1280px · 저용량', maxEdge: 1280, quality: 0.72 },
  { key: 'normal', label: '일반화질', desc: '1920px · 추천', maxEdge: 1920, quality: 0.82 },
  { key: 'high', label: '고화질', desc: '2560px · 선명', maxEdge: 2560, quality: 0.92 },
  { key: 'origin', label: '원본 크기', desc: '크기 유지 · 재압축', maxEdge: 0, quality: 0.9 },
]

const FORMAT_EXT = { jpeg: 'jpg', webp: 'webp', png: 'png' }

export default function ImageResizer() {
  const { theme, setTheme } = useTheme()
  const inputRef = useRef(null)
  const idRef = useRef(0)

  const [images, setImages] = useState([])
  const [preset, setPreset] = useState('normal')
  const [maxEdge, setMaxEdge] = useState(1920)
  const [quality, setQuality] = useState(0.82)
  const [format, setFormat] = useState('jpeg')
  const [busy, setBusy] = useState(null)
  const [dragOver, setDragOver] = useState(false)

  // 언마운트 시 objectURL 정리
  useEffect(
    () => () => {
      images.forEach((im) => {
        URL.revokeObjectURL(im.url)
        if (im.result) URL.revokeObjectURL(im.result.url)
      })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  function applyPreset(p) {
    setPreset(p.key)
    setMaxEdge(p.maxEdge)
    setQuality(p.quality)
  }

  // ---------- 파일 추가 ----------
  async function addFiles(fileList) {
    const files = Array.from(fileList).filter(
      (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|gif|avif)$/i.test(f.name),
    )
    if (!files.length) return
    setBusy('이미지 불러오는 중…')
    const added = []
    for (const f of files) {
      try {
        const { img, url, width, height } = await loadImage(f)
        added.push({
          id: ++idRef.current,
          name: f.name,
          img,
          url,
          width,
          height,
          size: f.size,
          result: null,
        })
      } catch (err) {
        console.error(err)
        alert(`'${f.name}' 을(를) 읽지 못했어요. 지원하지 않는 형식일 수 있어요.`)
      }
    }
    setImages((prev) => [...prev, ...added])
    setBusy(null)
  }

  function onDrop(e) {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files)
  }

  function removeImage(id) {
    setImages((prev) => {
      const target = prev.find((im) => im.id === id)
      if (target) {
        URL.revokeObjectURL(target.url)
        if (target.result) URL.revokeObjectURL(target.result.url)
      }
      return prev.filter((im) => im.id !== id)
    })
  }

  function clearAll() {
    images.forEach((im) => {
      URL.revokeObjectURL(im.url)
      if (im.result) URL.revokeObjectURL(im.result.url)
    })
    setImages([])
  }

  // ---------- 변환 ----------
  async function convertOne(im) {
    const target = fitSize(im.width, im.height, maxEdge)
    const blob = await encodeImage(im.img, {
      width: target.width,
      height: target.height,
      format,
      quality,
    })
    return {
      url: URL.createObjectURL(blob),
      blob,
      width: target.width,
      height: target.height,
      size: blob.size,
    }
  }

  async function convertAll() {
    if (!images.length) return
    setBusy('변환 중…')
    await new Promise((r) => setTimeout(r, 20))
    const results = []
    for (const im of images) {
      try {
        if (im.result) URL.revokeObjectURL(im.result.url)
        results.push([im.id, await convertOne(im)])
      } catch (err) {
        console.error(err)
      }
    }
    const map = new Map(results)
    setImages((prev) => prev.map((im) => (map.has(im.id) ? { ...im, result: map.get(im.id) } : im)))
    setBusy(null)
  }

  function downloadOne(im) {
    if (!im.result) return
    downloadBlob(im.result.blob, `${stripExt(im.name)}.${FORMAT_EXT[format]}`)
  }

  async function downloadAll() {
    const ready = images.filter((im) => im.result)
    if (!ready.length) return
    // 여러 장이면 순서대로 저장 (브라우저 다운로드 큐에 살짝 간격)
    for (const im of ready) {
      downloadOne(im)
      if (ready.length > 1) await new Promise((r) => setTimeout(r, 250))
    }
  }

  const hasResults = images.some((im) => im.result)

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
            이미지 리사이저<em>.image</em>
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
            <span className="gradient-text">이미지 리사이저</span>
          </h1>
          <p className="editor-sub">
            사진을 올리면 적당한 크기·화질로 변환해서 저장할 수 있어요. 프리셋을 고르거나 크기·품질을
            직접 조절하세요. 모든 처리는 브라우저 안에서만 이뤄집니다.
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
          <Icon name="image" size={30} />
          <strong>사진을 드래그하거나 클릭해서 추가</strong>
          <span>jpg · png · webp · gif — 여러 장 한꺼번에 가능</span>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files)
              e.target.value = ''
            }}
          />
        </div>

        {images.length > 0 && (
          <>
            {/* 화질 프리셋 */}
            <div className="preset-row">
              {PRESETS.map((p) => (
                <button
                  key={p.key}
                  className={`preset ${preset === p.key ? 'on' : ''}`}
                  onClick={() => applyPreset(p)}
                >
                  <strong>{p.label}</strong>
                  <span>{p.desc}</span>
                </button>
              ))}
            </div>

            {/* 세부 설정 */}
            <div className="toolbar wrap">
              <span className="toolbar-label">저장 형식</span>
              <div className="seg">
                <button className={format === 'jpeg' ? 'on' : ''} onClick={() => setFormat('jpeg')}>
                  JPG
                </button>
                <button className={format === 'webp' ? 'on' : ''} onClick={() => setFormat('webp')}>
                  WebP
                </button>
                <button className={format === 'png' ? 'on' : ''} onClick={() => setFormat('png')}>
                  PNG
                </button>
              </div>

              <label className="field">
                <span>최대 크기(긴 변, px · 0=원본)</span>
                <input
                  type="number"
                  min="0"
                  step="10"
                  value={maxEdge}
                  onChange={(e) => {
                    setPreset('custom')
                    setMaxEdge(Math.max(0, Math.round(Number(e.target.value) || 0)))
                  }}
                />
              </label>

              {format !== 'png' && (
                <label className="fx fx-vol">
                  <span>
                    품질 <b>{Math.round(quality * 100)}%</b>
                  </span>
                  <input
                    type="range"
                    min="0.3"
                    max="1"
                    step="0.01"
                    value={quality}
                    onChange={(e) => {
                      setPreset('custom')
                      setQuality(clamp(Number(e.target.value), 0.3, 1))
                    }}
                  />
                </label>
              )}
            </div>

            <div className="merge-bar">
              <span className="merge-info">
                사진 <strong>{images.length}</strong>장
              </span>
              <div className="track-actions">
                <button className="btn ghost" onClick={clearAll}>
                  <Icon name="trash" size={16} /> 모두 지우기
                </button>
                <button className="btn big" onClick={convertAll}>
                  <Icon name="swap" size={18} /> 변환하기
                </button>
                {hasResults && (
                  <button className="btn ghost big" onClick={downloadAll}>
                    <Icon name="download" size={18} /> 전체 저장
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {busy && (
          <div className="busy">
            <span className="spinner" /> {busy}
          </div>
        )}

        {/* 이미지 목록 */}
        {images.map((im) => {
          const r = im.result
          const ratio = r ? r.size / im.size : null
          const saved = r ? Math.max(0, Math.round((1 - ratio) * 100)) : 0
          return (
            <div key={im.id} className="imgcard">
              <div className="imgcard-thumbs">
                <figure className="thumb">
                  <img src={im.url} alt={im.name} loading="lazy" />
                  <figcaption>
                    원본 · {im.width}×{im.height} · {formatBytes(im.size)}
                  </figcaption>
                </figure>
                <span className="imgcard-arrow">
                  <Icon name="arrow" size={20} />
                </span>
                <figure className={`thumb ${r ? 'is-result' : 'is-empty'}`}>
                  {r ? (
                    <img src={r.url} alt={`${im.name} 결과`} loading="lazy" />
                  ) : (
                    <div className="thumb-placeholder">변환 전</div>
                  )}
                  <figcaption>
                    {r ? (
                      <>
                        결과 · {r.width}×{r.height} · {formatBytes(r.size)}
                      </>
                    ) : (
                      '변환하면 여기에 표시돼요'
                    )}
                  </figcaption>
                </figure>
              </div>

              <div className="imgcard-foot">
                <div className="imgcard-meta">
                  <strong title={im.name}>{im.name}</strong>
                  {r && (
                    <span className={`chip-badge ${ratio <= 1 ? 'good' : 'up'}`}>
                      {ratio <= 1 ? `▼ ${saved}% 절약` : `▲ ${Math.round((ratio - 1) * 100)}% 증가`}
                    </span>
                  )}
                </div>
                <div className="track-actions">
                  <button className="mini-btn danger" onClick={() => removeImage(im.id)} aria-label="삭제">
                    <Icon name="trash" size={16} />
                  </button>
                  <button className="btn" onClick={() => downloadOne(im)} disabled={!r}>
                    <Icon name="download" size={16} /> 저장
                  </button>
                </div>
              </div>
            </div>
          )
        })}

        {images.length === 0 && !busy && (
          <p className="hint">⬆️ 위에 사진을 올리면 변환을 시작할 수 있어요.</p>
        )}
      </main>
    </div>
  )
}
