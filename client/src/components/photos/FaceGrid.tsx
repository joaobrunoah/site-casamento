import React, { useState } from 'react';
import { AdminFace } from '../../utils/photosApi';

/** How many faces show at first and how many each "Ver mais" adds. */
const PAGE_SIZE = 10;

interface Props {
  faces: AdminFace[];
  selected: Set<string>;
  onToggle: (faceId: string) => void;
}

/**
 * Selectable face crops. The preview panel shows the whole photo with the face
 * outlined, for the last face hovered or tapped, so "who is this?" can be
 * answered without leaving the grid.
 */
const FaceGrid: React.FC<Props> = ({ faces, selected, onToggle }) => {
  const [preview, setPreview] = useState<AdminFace | null>(null);
  // Not reset when `faces` changes, so a reload after an edit keeps the
  // admin's place. Callers key the grid by person to start over at 10.
  const [visible, setVisible] = useState(PAGE_SIZE);
  const shown = faces.slice(0, visible);
  const remaining = faces.length - shown.length;

  return (
    <div className="face-grid-layout">
      <div className="face-grid-column">
        <div className="face-grid">
          {shown.map((face) => (
            <button
              key={face.id}
              className={`face-tile ${selected.has(face.id) ? 'selected' : ''}`}
              onMouseEnter={() => setPreview(face)}
              onClick={() => {
                setPreview(face);
                onToggle(face.id);
              }}
            >
              {face.cropUrl ? <img src={face.cropUrl} alt="" loading="lazy" /> : <span>sem recorte</span>}
            </button>
          ))}
        </div>
        {remaining > 0 && (
          <button className="face-grid-more" onClick={() => setVisible((v) => v + PAGE_SIZE)}>
            Ver mais ({remaining} {remaining === 1 ? 'restante' : 'restantes'})
          </button>
        )}
      </div>
      <aside className="face-preview">
        {preview?.thumbUrl ? (
          <div className="face-preview-frame">
            <img src={preview.thumbUrl} alt="" />
            {preview.bbox && (
              <div
                className="face-preview-box"
                style={{
                  left: `${preview.bbox.x * 100}%`,
                  top: `${preview.bbox.y * 100}%`,
                  width: `${preview.bbox.w * 100}%`,
                  height: `${preview.bbox.h * 100}%`,
                }}
              />
            )}
          </div>
        ) : (
          <p>Passe o mouse num rosto para ver a foto.</p>
        )}
      </aside>
    </div>
  );
};

export default FaceGrid;
