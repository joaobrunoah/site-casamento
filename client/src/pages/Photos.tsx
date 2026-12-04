import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Lightbox from '../components/photos/Lightbox';
import PasswordGate from '../components/photos/PasswordGate';
import PeopleFilter from '../components/photos/PeopleFilter';
import PhotoGrid from '../components/photos/PhotoGrid';
import { filterByPeople, parseSelection } from '../utils/photoFilter';
import {
  GuestIndex,
  WrongPasswordError,
  clearGuestPassword,
  fetchGuestIndex,
  getGuestPassword,
  saveGuestPassword,
} from '../utils/photosApi';
import './Photos.css';

const REFRESH_COOLDOWN_MS = 60_000;

const Photos: React.FC = () => {
  const [index, setIndex] = useState<GuestIndex | null>(null);
  const [needsPassword, setNeedsPassword] = useState(() => !getGuestPassword());
  const [gateError, setGateError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();
  const lastRefresh = useRef(0);
  // Mirrors whether an index is loaded, so `load` can stay stable.
  const hasIndex = useRef(false);

  const load = useCallback(async (password: string) => {
    try {
      const data = await fetchGuestIndex(password);
      saveGuestPassword(password);
      hasIndex.current = true;
      setIndex(data);
      setNeedsPassword(false);
      setGateError(null);
      setLoadError(null);
    } catch (error) {
      if (error instanceof WrongPasswordError) {
        // A saved password that stopped working means it was changed.
        const wasSaved = getGuestPassword() === password;
        clearGuestPassword();
        hasIndex.current = false;
        setIndex(null);
        setNeedsPassword(true);
        setGateError(wasSaved ? 'A senha mudou. Digite a nova senha.' : 'Senha incorreta');
      } else if (!hasIndex.current) {
        setLoadError('Não foi possível carregar as fotos. Tente recarregar a página.');
        // The gate is still up when a password was just typed; show it there too.
        setGateError('Não foi possível conectar. Tente de novo.');
      }
      // A failed background refresh keeps the loaded gallery; the cooldown allows a retry.
    }
  }, []);

  useEffect(() => {
    const saved = getGuestPassword();
    if (saved) load(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signed URLs expire after two hours; a failing image means it is time to refetch.
  const refreshOnError = useCallback(() => {
    const saved = getGuestPassword();
    if (!saved || Date.now() - lastRefresh.current < REFRESH_COOLDOWN_MS) return;
    lastRefresh.current = Date.now();
    load(saved);
  }, [load]);

  const peopleById = useMemo(() => new Map((index?.people ?? []).map((p) => [p.id, p])), [index]);
  const selected = useMemo(
    () => parseSelection(params.get('p'), new Set(peopleById.keys())),
    [params, peopleById],
  );
  const shown = useMemo(() => filterByPeople(index?.photos ?? [], selected), [index, selected]);

  const setSelected = (ids: string[]) => {
    setOpen(null);
    setParams(ids.length ? { p: ids.join(',') } : {}, { replace: true });
  };

  if (needsPassword) {
    return (
      <div className="photos-page">
        <PasswordGate error={gateError} onSubmit={load} />
      </div>
    );
  }

  if (loadError) return <div className="photos-page"><p className="photos-error">{loadError}</p></div>;
  if (!index) return <div className="photos-page"><p className="photos-loading">Carregando fotos...</p></div>;

  return (
    <div className="photos-page">
      <div className="photos-sticky">
        <PeopleFilter people={index.people} selected={selected} onChange={setSelected} />
        <p className="photos-count">
          {shown.length} {shown.length === 1 ? 'foto' : 'fotos'}
        </p>
      </div>
      {shown.length === 0 ? (
        <p className="photos-empty">Nenhuma foto com todas essas pessoas juntas.</p>
      ) : (
        <PhotoGrid
          key={selected.join(',')}
          photos={shown}
          onOpen={setOpen}
          onImageError={refreshOnError}
        />
      )}
      {open !== null && (
        <Lightbox
          photos={shown}
          index={open}
          people={peopleById}
          onClose={() => setOpen(null)}
          onNavigate={setOpen}
          onPickPerson={(id) => setSelected([id])}
          onImageError={refreshOnError}
        />
      )}
    </div>
  );
};

export default Photos;
