// 브라우저 canvas 기반 이미지 리사이즈/재인코딩 헬퍼.
// 모든 처리는 사용자의 브라우저 안에서만 이뤄지고 서버로 올라가지 않습니다.

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n))

// 사람이 읽기 좋은 용량 문자열 (예: 1.2 MB)
export function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '-'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let n = bytes / 1024
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`
}

// File → 화면에 그릴 수 있는 이미지 엘리먼트
export function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => resolve({ img, url, width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('이미지를 읽지 못했어요.'))
    }
    img.src = url
  })
}

// 긴 변 기준 최대 크기에 맞춰 목표 크기 계산 (원본보다 키우지는 않음)
export function fitSize(width, height, maxEdge) {
  if (!maxEdge || maxEdge <= 0) return { width, height }
  const long = Math.max(width, height)
  if (long <= maxEdge) return { width, height }
  const scale = maxEdge / long
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

const MIME = {
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  png: 'image/png',
}

// 이미지 엘리먼트를 지정한 크기/포맷/품질로 다시 그려 Blob 생성
export function encodeImage(img, { width, height, format, quality }) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    // JPEG는 투명도가 없으니 흰 배경을 깔아줌
    if (format === 'jpeg') {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
    }
    ctx.drawImage(img, 0, 0, width, height)
    const mime = MIME[format] || MIME.jpeg
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('이미지 인코딩에 실패했어요.'))
      },
      mime,
      format === 'png' ? undefined : quality,
    )
  })
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
