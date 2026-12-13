// 사진 저장: 회전 보정, 긴 변 축소, JPEG 재압축. sharp는 기본으로 EXIF(촬영 위치 포함)를 지운다.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function createMediaStore({ mediaDir, maxEdge, quality, sharpImpl }) {
  const root = path.resolve(mediaDir);
  let sharpPromise = sharpImpl ? Promise.resolve(sharpImpl) : null;
  const getSharp = () => (sharpPromise ??= import('sharp').then((m) => m.default));

  const abs = (rel) => {
    const p = path.resolve(root, rel);
    if (!p.startsWith(root + path.sep)) throw new Error('잘못된 사진 경로');
    return p;
  };

  return {
    root,
    async saveImage(buffer, folder) {
      const sharp = await getSharp();
      let meta;
      try { meta = await sharp(buffer).metadata(); } catch { meta = null; }
      if (!meta || !['jpeg', 'png', 'webp', 'heif', 'avif', 'tiff', 'gif'].includes(meta.format)) {
        throw Object.assign(new Error('이미지 파일이 아닙니다'), { status: 400 });
      }
      const { data, info } = await sharp(buffer)
        .rotate()
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      const rel = `${folder}/${crypto.randomUUID()}.jpg`;
      const target = abs(rel);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp`;
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, target);
      return { path: rel, width: info.width, height: info.height, bytes: data.length };
    },
    async remove(paths) {
      for (const rel of paths || []) {
        if (!rel) continue;
        await fs.rm(abs(rel), { force: true });
      }
    },
  };
}
