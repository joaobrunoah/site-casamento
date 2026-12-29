import React, { useEffect, useRef, useState } from 'react';
import { PhotoEntry } from '../../utils/photosApi';

const BATCH = 50;

interface Props {
  photos: PhotoEntry[];
  onOpen: (index: number) => void;
  onImageError: () => void;
  /** When given, the grid is in selection mode: a tap toggles a photo instead of opening it. */
  picked?: Set<string>;
  onTogglePick?: (id: string) => void;
}

/** Renders 50 thumbnails at a time and appends more as the sentinel scrolls into view. */
const PhotoGrid: React.FC<Props> = ({ photos, onOpen, onImageError, picked, onTogglePick }) => {
  const [visible, setVisible] = useState(BATCH);
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible((v) => Math.min(v + BATCH, photos.length));
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [photos.length, visible]); // re-observe after each batch, or a tall screen that still shows the sentinel never loads more

  return (
    <>
      <div className="photo-grid">
        {photos.slice(0, visible).map((photo, i) => (
          <button
            key={photo.id}
            className={`photo-grid-item ${picked?.has(photo.id) ? 'picked' : ''}`}
            onClick={() => (picked && onTogglePick ? onTogglePick(photo.id) : onOpen(i))}
            aria-pressed={picked ? picked.has(photo.id) : undefined}
          >
            <img src={photo.thumbUrl} alt="" loading="lazy" onError={onImageError} />
            {picked && <span className="photo-grid-check" aria-hidden="true">✓</span>}
          </button>
        ))}
      </div>
      {visible < photos.length && <div ref={sentinel} className="photo-grid-sentinel" />}
    </>
  );
};

export default PhotoGrid;
