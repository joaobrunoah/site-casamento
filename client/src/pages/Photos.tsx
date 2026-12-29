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
  fetchOriginalDownloads,
  getGuestPassword,
  saveGuestPassword,
} from '../utils/photosApi';
import { ZipProgress, downloadAsZips } from '../utils/zipDownload';
import './Photos.css';

const REFRESH_COOLDOWN_MS = 60_000;

const Photos: React.FC = () => {
  const [index, setIndex] = useState<GuestIndex | null>(null);
  const [needsPassword, setNeedsPassword] = useState(() => !getGuestPassword());
  const [gateError, setGateError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  // Selection for download. Kept by id, so it survives changing the filter.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<ZipProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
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

  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const stopPicking = () => {
    setPicking(false);
    setPicked(new Set());
    setDownloadError(null);
  };

  const allShownPicked = shown.length > 0 && shown.every((p) => picked.has(p.id));

  const download = async () => {
    const password = getGuestPassword();
    if (!password || picked.size === 0) return;
    setDownloadError(null);
    setProgress({ done: 0, total: picked.size });
    try {
      // In gallery order, so the zip lists them as the page does.
      const ids = (index?.photos ?? []).filter((p) => picked.has(p.id)).map((p) => p.id);
      const files = await fetchOriginalDownloads(password, ids);
      await downloadAsZips(files, 'fotos-casamento', setProgress);
      stopPicking();
    } catch (error) {
      if (error instanceof WrongPasswordError) return load(password);
      setDownloadError('O download falhou. Tente de novo, talvez com menos fotos.');
    } finally {
      setProgress(null);
    }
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
        <div className="photos-toolbar">
          <p className="photos-count">
            {shown.length} {shown.length === 1 ? 'foto' : 'fotos'}
            {picking && ` · ${picked.size} ${picked.size === 1 ? 'selecionada' : 'selecionadas'}`}
          </p>
          {!picking ? (
            <button className="photos-action" onClick={() => setPicking(true)}>
              Selecionar
            </button>
          ) : progress ? (
            <span className="photos-progress">
              Baixando {progress.done} de {progress.total}...
            </span>
          ) : (
            <div className="photos-actions">
              <button
                className="photos-action"
                onClick={() =>
                  setPicked((prev) => {
                    const next = new Set(prev);
                    shown.forEach((p) => (allShownPicked ? next.delete(p.id) : next.add(p.id)));
                    return next;
                  })
                }
              >
                {allShownPicked ? 'Desmarcar todas' : 'Selecionar todas'}
              </button>
              <button className="photos-action photos-action-primary" disabled={picked.size === 0} onClick={download}>
                Baixar
              </button>
              <button className="photos-action" onClick={stopPicking}>
                Cancelar
              </button>
            </div>
          )}
        </div>
        {picking && !progress && picked.size > 0 && (
          <p className="photos-hint">
            Fotos na qualidade original, cerca de {Math.max(1, Math.round(picked.size * 15))} MB.
            {picked.size > 30 && ' Vão em mais de um arquivo .zip.'}
          </p>
        )}
        {downloadError && <p className="photos-error">{downloadError}</p>}
      </div>
      {shown.length === 0 ? (
        <p className="photos-empty">Nenhuma foto com todas essas pessoas juntas.</p>
      ) : (
        <PhotoGrid
          key={selected.join(',')}
          photos={shown}
          onOpen={setOpen}
          onImageError={refreshOnError}
          picked={picking ? picked : undefined}
          onTogglePick={togglePick}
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
