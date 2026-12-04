import React, { useMemo, useState } from 'react';
import { GuestPerson } from '../../utils/photosApi';
import { searchPeople, toggleId } from '../../utils/photoFilter';
import FaceAvatar from './FaceAvatar';

interface Props {
  people: GuestPerson[];
  selected: string[];
  onChange: (ids: string[]) => void;
}

const PeopleFilter: React.FC<Props> = ({ people, selected, onChange }) => {
  const [query, setQuery] = useState('');
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const matches = useMemo(() => searchPeople(people, query), [people, query]);

  return (
    <div className="people-filter">
      <h2 className="people-filter-title">Quem você quer ver?</h2>
      <input
        className="people-filter-search"
        type="search"
        placeholder="Buscar pelo nome"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      {selected.length > 0 && (
        <div className="people-filter-selected">
          {selected.map((id) => {
            const person = byId.get(id);
            return (
              <span key={id} className="people-chip">
                <FaceAvatar url={person?.coverUrl ?? null} name={person?.name} size={28} />
                {person?.name && <span>{person.name}</span>}
                <button aria-label="Remover do filtro" onClick={() => onChange(selected.filter((x) => x !== id))}>
                  ×
                </button>
              </span>
            );
          })}
          <button className="people-filter-clear" onClick={() => onChange([])}>
            Limpar
          </button>
        </div>
      )}

      <div className="people-strip">
        {matches.map((person) => (
          <button
            key={person.id}
            className={`people-strip-item ${selected.includes(person.id) ? 'selected' : ''}`}
            onClick={() => onChange(toggleId(selected, person.id))}
            title={person.name ?? undefined}
          >
            <FaceAvatar url={person.coverUrl} name={person.name} size={56} />
            {person.name && <span className="people-strip-name">{person.name}</span>}
          </button>
        ))}
        {matches.length === 0 && <p className="people-strip-empty">Ninguém encontrado com esse nome.</p>}
      </div>
    </div>
  );
};

export default PeopleFilter;
