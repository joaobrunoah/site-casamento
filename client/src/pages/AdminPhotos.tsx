import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import FaceAvatar from '../components/photos/FaceAvatar';
import UnassignedQueue from '../components/photos/UnassignedQueue';
import { AdminIndex, fetchAdminIndex } from '../utils/photosApi';
import { searchPeople } from '../utils/photoFilter';
import './AdminGifts.css';
import './AdminPhotos.css';

type Tab = 'pessoas' | 'sem-dono';

const PeopleTab: React.FC = () => {
  const [index, setIndex] = useState<AdminIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    fetchAdminIndex().then(setIndex).catch((e: Error) => setError(e.message));
  }, []);

  const people = useMemo(() => searchPeople(index?.people ?? [], query), [index, query]);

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
      <p className="admin-photos-count">{people.length} pessoas</p>
      <div className="person-cards">
        {people.map((person) => (
          <Link key={person.id} to={`/admin/fotos/pessoas/${person.id}`} className="person-card">
            <FaceAvatar url={person.coverUrl} name={person.name} size={96} />
            <span className="person-card-name">{person.name}</span>
            <span className="person-card-meta">{person.photoCount} fotos</span>
            <span className="person-card-badges">
              {!person.named && <span className="badge">sem nome</span>}
              {person.hidden && <span className="badge badge-hidden">oculto</span>}
            </span>
          </Link>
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
