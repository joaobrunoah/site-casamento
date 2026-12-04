import React, { useState } from 'react';
import { AdminFace } from '../../utils/photosApi';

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

  return (
    <div className="face-grid-layout">
      <div className="face-grid">
        {faces.map((face) => (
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
