// 지점 사진: 여러 장 선택 → 브라우저에서 줄이기(rules.json upload_target_kb) → 업로드, 캡션, 순서, 삭제
import { useRef, useState } from 'react'
import { api, errorMessage, mediaUrl, type SpotImage } from '../../api'
import { Button, useConfirm, useToast } from '../../components/ui'
import { formatBytes, shrinkImage, uploadTargetBytes } from '../../lib/image'
import { reorderImages } from './spotForm'

interface UploadLog {
  key: number
  name: string
  originalBytes: number
  state: 'shrinking' | 'uploading' | 'done' | 'error'
  shrunkBytes?: number
  width?: number
  height?: number
  original?: boolean
  error?: string
}

export function SpotImages({ spotId, images, onChange, onReload }: {
  /** 저장 전 새 지점이면 null (사진은 저장한 뒤에 올릴 수 있다) */
  spotId: string | null
  images: SpotImage[]
  onChange: (images: SpotImage[]) => void
  /** 순서 저장이 중간에 실패했을 때 서버 값으로 다시 받기 */
  onReload: () => Promise<void>
}) {
  const confirm = useConfirm()
  const toast = useToast()
  const fileInput = useRef<HTMLInputElement>(null)
  const [logs, setLogs] = useState<UploadLog[]>([])
  const [uploading, setUploading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [captions, setCaptions] = useState<Record<string, string>>({})
  const seq = useRef(0)
  const target = uploadTargetBytes()

  if (!spotId) {
    return (
      <section className="card">
        <h2>사진</h2>
        <p className="muted">새 지점은 먼저 저장한 뒤에 사진을 올릴 수 있습니다.</p>
      </section>
    )
  }
  const id = spotId

  const patchLog = (key: number, p: Partial<UploadLog>) =>
    setLogs((xs) => xs.map((x) => (x.key === key ? { ...x, ...p } : x)))

  async function upload(files: File[]) {
    if (!files.length) return
    setUploading(true)
    const entries = files.map((f) => ({ key: ++seq.current, name: f.name, originalBytes: f.size, state: 'shrinking' as const }))
    setLogs((xs) => [...entries, ...xs].slice(0, 20))
    let list = images
    for (let i = 0; i < files.length; i++) {
      const key = entries[i].key
      try {
        const shrunk = await shrinkImage(files[i], { targetBytes: target })
        patchLog(key, { state: 'uploading', shrunkBytes: shrunk.blob.size, width: shrunk.width, height: shrunk.height, original: shrunk.original })
        const img = await api.uploadSpotImage(id, shrunk.blob, '')
        list = [...list, img]
        onChange(list)
        patchLog(key, { state: 'done' })
      } catch (e) {
        patchLog(key, { state: 'error', error: errorMessage(e) })
      }
    }
    setUploading(false)
    if (fileInput.current) fileInput.current.value = ''
  }

  async function saveCaption(img: SpotImage) {
    const caption = captions[img.id]
    if (caption === undefined || caption === img.caption) return
    setBusyId(img.id)
    try {
      const updated = await api.updateImage(img.id, { caption })
      onChange(images.map((x) => (x.id === img.id ? { ...x, caption: updated.caption } : x)))
      setCaptions(({ [img.id]: _done, ...rest }) => rest)
      toast.success('캡션을 저장했습니다')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  async function move(from: number, to: number) {
    const { list, changes } = reorderImages(images, from, to)
    if (!changes.length) return
    setBusyId(images[from].id)
    onChange(list)
    try {
      for (const c of changes) await api.updateImage(c.id, { sort_order: c.sort_order })
    } catch (e) {
      toast.error(`순서를 저장하지 못했습니다: ${errorMessage(e)}`)
      await onReload()
    } finally {
      setBusyId(null)
    }
  }

  async function remove(img: SpotImage, index: number) {
    const ok = await confirm({
      title: `사진 ${index + 1}을(를) 삭제할까요?`,
      message: (
        <div className="stack">
          <img className="confirm-thumb" src={mediaUrl(img.path)} alt="" />
          <p>{index === 0 ? '대표 사진입니다. 지우면 다음 사진이 대표 사진이 됩니다. ' : ''}되돌릴 수 없습니다.</p>
        </div>
      ),
      confirmLabel: '삭제',
      danger: true,
    })
    if (!ok) return
    setBusyId(img.id)
    try {
      await api.deleteImage(img.id)
      onChange(images.filter((x) => x.id !== img.id))
      toast.success('사진을 삭제했습니다')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="card">
      <div className="row">
        <h2>사진 {images.length}장</h2>
        <span className="spacer" />
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-label="사진 파일 고르기"
          onChange={(e) => void upload(Array.from(e.target.files ?? []))}
        />
        <Button variant="primary" busy={uploading} onClick={() => fileInput.current?.click()}>사진 올리기</Button>
      </div>
      <p className="muted small">
        올리기 전에 브라우저에서 장당 {formatBytes(target)} 안팎으로 줄입니다 (서버 데이터 한도 절약). 첫 번째 사진이 대표 사진입니다.
      </p>

      {logs.length > 0 && (
        <ul className="upload-log small" aria-label="업로드 기록">
          {logs.map((l) => (
            <li key={l.key} className={l.state === 'error' ? 'error' : undefined}>
              <b>{l.name}</b> 원본 {formatBytes(l.originalBytes)}
              {l.shrunkBytes !== undefined && <> → {l.original ? '그대로' : '줄인 크기'} {formatBytes(l.shrunkBytes)} ({l.width}×{l.height})</>}
              {' · '}
              {l.state === 'shrinking' ? '줄이는 중' : l.state === 'uploading' ? '올리는 중' : l.state === 'done' ? '완료' : `실패: ${l.error}`}
            </li>
          ))}
        </ul>
      )}

      {images.length === 0 ? (
        <p className="muted">사진이 없습니다.</p>
      ) : (
        <ol className="image-list">
          {images.map((img, i) => {
            const caption = captions[img.id] ?? img.caption
            const changed = captions[img.id] !== undefined && captions[img.id] !== img.caption
            const busy = busyId === img.id
            return (
              <li key={img.id} className="image-item" data-testid="spot-image">
                <img src={mediaUrl(img.path)} alt={img.caption || `사진 ${i + 1}`} loading="lazy" />
                <div className="image-meta stack">
                  <div className="row small">
                    <b>{i + 1}{i === 0 ? ' · 대표 사진' : ''}</b>
                    <span className="muted">
                      {img.width && img.height ? `${img.width}×${img.height}` : ''}{img.bytes ? ` · ${formatBytes(img.bytes)}` : ''}
                    </span>
                  </div>
                  <div className="row">
                    <input
                      className="grow"
                      value={caption}
                      maxLength={200}
                      placeholder="캡션 (선택)"
                      aria-label={`사진 ${i + 1} 캡션`}
                      onChange={(e) => setCaptions((c) => ({ ...c, [img.id]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === 'Enter') void saveCaption(img) }}
                    />
                    <Button size="sm" disabled={!changed} busy={busy && changed} onClick={() => void saveCaption(img)}>캡션 저장</Button>
                  </div>
                  <div className="row">
                    <Button size="sm" disabled={i === 0 || !!busyId} aria-label={`사진 ${i + 1} 앞으로`} onClick={() => void move(i, i - 1)}>↑ 앞으로</Button>
                    <Button size="sm" disabled={i === images.length - 1 || !!busyId} aria-label={`사진 ${i + 1} 뒤로`} onClick={() => void move(i, i + 1)}>↓ 뒤로</Button>
                    <span className="spacer" />
                    <Button size="sm" variant="danger" disabled={!!busyId} aria-label={`사진 ${i + 1} 삭제`} onClick={() => void remove(img, i)}>삭제</Button>
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
