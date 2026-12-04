import React, { useMemo, useState } from 'react';
import { AdminPerson } from '../../utils/photosApi';
import { searchPeople } from '../../utils/photoFilter';
import FaceAvatar from './FaceAvatar';

interface Props {
  people: AdminPerson[];
  title: string;
  excludeId?: string;
  allowCreate?: boolean;
  onPick: (personId: string) => void;
  onCreate?: (name: string) => void;
  onClose: () => void;
}

const PersonPicker: React.FC<Props> = ({ people, title, excludeId, allowCreate, onPick, onCreate, onClose }) => {
  const [query, setQuery] = useState('');
  const options = useMemo(
    () => searchPeople(people.filter((p) => p.id !== excludeId), query),
    [people, excludeId, query],
  );
  const trimmed = query.trim();

  return (
    <div className="picker-backdrop" onClick={onClose}>
      <div className="picker" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="picker-header">
          <h3>{title}</h3>
          <button onClick={onClose} aria-label="Fechar">×</button>
        </div>
        <input
          autoFocus
          type="search"
          placeholder="Buscar pelo nome"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {allowCreate && onCreate && trimmed && (
          <button className="picker-create" onClick={() => onCreate(trimmed)}>
            + Criar “{trimmed}”
          </button>
        )}
        <div className="picker-list">
          {options.map((person) => (
            <button key={person.id} className="picker-option" onClick={() => onPick(person.id)}>
              <FaceAvatar url={person.coverUrl} name={person.name} size={36} />
              <span>{person.name}</span>
              <span className="picker-count">{person.photoCount} fotos</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export default PersonPicker;
