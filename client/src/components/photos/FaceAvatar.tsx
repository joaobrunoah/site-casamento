import React from 'react';
import './photos.css';

interface Props {
  url: string | null;
  name?: string | null;
  size?: number;
  className?: string;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toUpperCase())
    .join('');
}

/** Face crops vary in size (up to 200px), so every avatar is sized here, never by the image. */
const FaceAvatar: React.FC<Props> = ({ url, name, size = 64, className = '' }) => {
  const style = { width: size, height: size };
  if (url) {
    return <img className={`face-avatar ${className}`} src={url} alt={name ?? 'Rosto'} style={style} loading="lazy" />;
  }
  return (
    <div className={`face-avatar face-avatar-empty ${className}`} style={style} aria-label={name ?? 'Rosto'}>
      {name ? initials(name) : '?'}
    </div>
  );
};

export default FaceAvatar;
