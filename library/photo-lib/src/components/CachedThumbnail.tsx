import { thumbnailRevision, subscribeThumbnails } from '../../../file-domain/thumbnailRefresh';
import { useEffect, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import HeicImage from './HeicImage';
import { isHeicPath } from '../lib/decodeHeic';
import type { ImageEntry } from '../types';

export default function CachedThumbnail({ image }: { image: ImageEntry }) {
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(thumbnailRevision);
  useEffect(() => subscribeThumbnails(setRevision), []);
  useEffect(() => setFailed(false), [image.path, image.modifiedMs, image.size, revision]);
  if (failed && isHeicPath(image.path)) return <HeicImage srcUrl={convertFileSrc(image.path, 'thumb')} alt={image.name} className="pv-thumb-img" />;
  if (failed) return <span className="pv-thumb-error">미리보기 없음</span>;
  return <img className="pv-thumb-img" src={`${convertFileSrc(image.path, 'thumb')}?w=512&v=${image.modifiedMs}-${image.size}&r=${revision}`}
    alt={image.name} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}
