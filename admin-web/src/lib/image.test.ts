import { describe, expect, it } from 'vitest'
import rulesJson from '@contracts/rules.json'
import { findEncoding, formatBytes, uploadTargetBytes } from './image'

// 가짜 인코더: 크기 ∝ 면적 × 품질
const fakeEncoder = (bytesAtFull: number, fullEdge: number) => {
  const calls: { edge: number; quality: number }[] = []
  const encode = async ({ edge, quality }: { edge: number; quality: number }) => {
    calls.push({ edge, quality })
    return { size: Math.round(bytesAtFull * (edge / fullEdge) ** 2 * quality) }
  }
  return { encode, calls }
}

describe('사진 줄이기 탐색', () => {
  it('목표는 rules.json upload_target_kb', () => {
    expect(uploadTargetBytes()).toBe(rulesJson.admin_warnings.upload_target_kb * 1024)
  })
  it('품질만 낮춰 맞출 수 있으면 긴 변은 그대로', async () => {
    const target = uploadTargetBytes()
    const { encode } = fakeEncoder(target * 1.2, 1600)
    const { result, attempt } = await findEncoding(encode, { targetBytes: target, maxEdge: 1600, sourceEdge: 4000 })
    expect(result.size).toBeLessThanOrEqual(target)
    expect(attempt.edge).toBe(1600)
  })
  it('품질로 부족하면 긴 변을 줄인다', async () => {
    const target = uploadTargetBytes()
    const { encode } = fakeEncoder(target * 6, 1600)
    const { result, attempt } = await findEncoding(encode, { targetBytes: target, maxEdge: 1600, sourceEdge: 1600 })
    expect(result.size).toBeLessThanOrEqual(target)
    expect(attempt.edge).toBeLessThan(1600)
  })
  it('작은 원본은 키우지 않는다', async () => {
    const { encode, calls } = fakeEncoder(10, 800)
    await findEncoding(encode, { targetBytes: uploadTargetBytes(), maxEdge: 1600, sourceEdge: 800 })
    expect(calls[0].edge).toBe(800)
  })
  it('끝까지 못 맞추면 가장 작은 결과', async () => {
    const { encode } = fakeEncoder(1e12, 1600)
    const { result } = await findEncoding(encode, { targetBytes: 1, maxEdge: 1600, sourceEdge: 1600 })
    expect(result.size).toBeGreaterThan(1)
  })
  it('formatBytes', () => {
    expect(formatBytes(512)).toBe('512B')
    expect(formatBytes(300 * 1024)).toBe('300KB')
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5MB')
  })
})
