import React, { useEffect, useRef } from 'react';
import { GuestPerson, PhotoEntry } from '../../utils/photosApi';
import FaceAvatar from './FaceAvatar';

interface Props {
  photos: PhotoEntry[];
  index: number;
  people: Map<string, GuestPerson>;
  onClose: () => void;
  onNavigate: (index: number) => void;
  onPickPerson: (personId: string) => void;
  onImageError: () => void;
}

const SWIPE_PX = 50;

const Lightbox: React.FC<Props> = ({ photos, index, people, onClose, onNavigate, onPickPerson, onImageError }) => {
  const photo = photos[index];
  const touchX = useRef<number | null>(null);
  const hasPrev = index > 0;
  const hasNext = index < photos.length - 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && hasPrev) onNavigate(index - 1);
      if (e.key === 'ArrowRight' && hasNext) onNavigate(index + 1);
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [index, hasPrev, hasNext, onClose, onNavigate]);

  if (!photo) return null;
  const inPhoto = photo.peopleIds.map((id) => people.get(id)).filter((p): p is GuestPerson => !!p);

  return (
    <div className="lightbox" role="dialog" aria-modal="true" onClick={onClose}>
      <div
        className="lightbox-content"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchX.current === null) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          touchX.current = null;
          if (dx > SWIPE_PX && hasPrev) onNavigate(index - 1);
          if (dx < -SWIPE_PX && hasNext) onNavigate(index + 1);
        }}
      >
        <button className="lightbox-close" onClick={onClose} aria-label="Fechar">×</button>
        <div className="lightbox-stage">
          {hasPrev && <button className="lightbox-nav prev" onClick={() => onNavigate(index - 1)} aria-label="Anterior">‹</button>}
          <img key={photo.id} src={photo.largeUrl} alt="" onError={onImageError} />
          {hasNext && <button className="lightbox-nav next" onClick={() => onNavigate(index + 1)} aria-label="Próxima">›</button>}
        </div>
        <div className="lightbox-footer">
          <div className="lightbox-people">
            {inPhoto.map((person) => (
              <button key={person.id} className="lightbox-person" onClick={() => onPickPerson(person.id)}>
                <FaceAvatar url={person.coverUrl} name={person.name} size={40} />
                {person.name && <span>{person.name}</span>}
              </button>
            ))}
          </div>
          <a className="lightbox-download" href={photo.largeUrl} download>
            Baixar
          </a>
        </div>
      </div>
    </div>
  );
};

export default Lightbox;
