import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import FaceAvatar from '../components/photos/FaceAvatar';
import UnassignedQueue from '../components/photos/UnassignedQueue';
import { AdminPeople, AdminPerson, fetchAdminPeople, updatePerson } from '../utils/photosApi';
import { searchPeople } from '../utils/photoFilter';
import './AdminGifts.css';
import './AdminPhotos.css';

type Tab = 'pessoas' | 'sem-dono';

const isNamed = (name: string) => !/^Pessoa \d+$/.test(name);

/** One person in the list, with the name and visibility editable in place. */
const PersonCard: React.FC<{
  person: AdminPerson;
  onSave: (changes: { name?: string; hidden?: boolean }) => Promise<void>;
}> = ({ person, onSave }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(person.name);
  const [error, setError] = useState(false);
  const link = `/admin/fotos/pessoas/${person.id}`;

  const save = (changes: { name?: string; hidden?: boolean }) => {
    setError(false);
    onSave(changes).catch(() => setError(true));
  };

  const finishEditing = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== person.name) save({ name: trimmed });
    else setDraft(person.name);
  };

  return (
    <div className={`person-card ${person.hidden ? 'person-card-hidden' : ''}`}>
      <Link to={link} className="person-card-photo" aria-label={`Ver rostos de ${person.name}`}>
        <FaceAvatar url={person.coverUrl} name={person.name} size={96} />
      </Link>
      {editing ? (
        <input
          className="person-card-input"
          value={draft}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finishEditing}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') {
              setDraft(person.name);
              setEditing(false);
            }
          }}
          aria-label="Nome"
        />
      ) : (
        <button
          type="button"
          className="person-card-name"
          title="Editar nome"
          onClick={() => {
            setDraft(person.name);
            setEditing(true);
          }}
        >
          {person.name} <span aria-hidden="true">✎</span>
        </button>
      )}
      <Link to={link} className="person-card-meta">{person.photoCount} fotos</Link>
      <span className="person-card-badges">
        {!person.named && <span className="badge">sem nome</span>}
        {person.hidden && <span className="badge badge-hidden">oculto</span>}
      </span>
      <button
        type="button"
        className="person-card-toggle"
        onClick={() => save({ hidden: !person.hidden })}
      >
        {person.hidden ? 'Mostrar' : 'Ocultar'}
      </button>
      {error && <span className="person-card-error">Não salvou. Tente de novo.</span>}
    </div>
  );
};

const PeopleTab: React.FC = () => {
  const [index, setIndex] = useState<AdminPeople | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    fetchAdminPeople().then(setIndex).catch((e: Error) => setError(e.message));
  }, []);

  // Hidden people go to the end; the stable sort keeps the server's order
  // (most photos first) within each group.
  const people = useMemo(
    () =>
      searchPeople(index?.people ?? [], query)
        .slice()
        .sort((a, b) => Number(a.hidden) - Number(b.hidden)),
    [index, query],
  );

  const totals = useMemo(() => {
    const all = index?.people ?? [];
    return { all: all.length, hidden: all.filter((p) => p.hidden).length };
  }, [index]);

  const replacePerson = (id: string, next: AdminPerson) =>
    setIndex((prev) => prev && { ...prev, people: prev.people.map((p) => (p.id === id ? next : p)) });

  /** Shows the change at once and sends one PATCH; puts it back if that fails. */
  const savePerson = async (person: AdminPerson, changes: { name?: string; hidden?: boolean }) => {
    const next = { ...person, ...changes };
    if (changes.name !== undefined) next.named = isNamed(changes.name);
    replacePerson(person.id, next);
    try {
      await updatePerson(person.id, changes);
    } catch (e) {
      replacePerson(person.id, person);
      throw e;
    }
  };

  if (error) return <p className="photos-error">{error}</p>;
  if (!index) return <p>Carregando pessoas...</p>;

  return (
    <>
      <input
        className="admin-photos-search"
        type="search"
        placeholder="Buscar pelo nome"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="admin-photos-count">
        {totals.all} pessoas no total · {totals.all - totals.hidden} aparecem · {totals.hidden} ocultas
        {query.trim() && ` · ${people.length} na busca`}
      </p>
      <div className="person-cards">
        {people.map((person) => (
          <PersonCard key={person.id} person={person} onSave={(changes) => savePerson(person, changes)} />
        ))}
      </div>
    </>
  );
};

const AdminPhotos: React.FC = () => {
  const { isAuthenticated } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('aba') === 'sem-dono' ? 'sem-dono' : 'pessoas';

  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;

  return (
    <div className="admin-gifts admin-photos">
      <div className="tabs-container">
        <button className={`tab-button ${tab === 'pessoas' ? 'active' : ''}`} onClick={() => setParams({})}>
          Pessoas
        </button>
        <button
          className={`tab-button ${tab === 'sem-dono' ? 'active' : ''}`}
          onClick={() => setParams({ aba: 'sem-dono' })}
        >
          Sem dono
        </button>
      </div>
      <div className="tab-content">
        {tab === 'pessoas' ? <PeopleTab /> : <UnassignedQueue />}
      </div>
    </div>
  );
};

export default AdminPhotos;
