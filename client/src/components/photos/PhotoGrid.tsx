import React, { useEffect, useRef, useState } from 'react';
import { PhotoEntry } from '../../utils/photosApi';

const BATCH = 200;

interface Props {
  photos: PhotoEntry[];
  onOpen: (index: number) => void;
  onImageError: () => void;
}

/** Renders 200 thumbnails at a time and appends more as the sentinel scrolls into view. */
const PhotoGrid: React.FC<Props> = ({ photos, onOpen, onImageError }) => {
  const [visible, setVisible] = useState(BATCH);
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => setVisible(BATCH), [photos]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setVisible((v) => Math.min(v + BATCH, photos.length));
      },
      { rootMargin: '600px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [photos.length]);

  return (
    <>
      <div className="photo-grid">
        {photos.slice(0, visible).map((photo, i) => (
          <button key={photo.id} className="photo-grid-item" onClick={() => onOpen(i)}>
            <img src={photo.thumbUrl} alt="" loading="lazy" onError={onImageError} />
          </button>
        ))}
      </div>
      {visible < photos.length && <div ref={sentinel} className="photo-grid-sentinel" />}
    </>
  );
};

export default PhotoGrid;
