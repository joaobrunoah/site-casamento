import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Lightbox from '../components/photos/Lightbox';
import PeopleFilter from '../components/photos/PeopleFilter';
import PhotoGrid from '../components/photos/PhotoGrid';
import { filterByPeople, parseSelection } from '../utils/photoFilter';
import { GuestIndex, MAX_ZIP_PHOTOS, ZipQuality, downloadPhotosZip, fetchGuestIndex } from '../utils/photosApi';
import './Photos.css';

const REFRESH_COOLDOWN_MS = 60_000;

/** Measured across the bucket; only used for the size estimates. */
const AVERAGE_MB: Record<ZipQuality, number> = { original: 15, leve: 0.25 };

const formatSize = (mb: number) => {
  if (mb >= 1000) return `${(mb / 1000).toFixed(1).replace('.', ',')} GB`;
  if (mb >= 1) return `${Math.round(mb)} MB`;
  return `${Math.max(1, Math.round(mb * 1000))} KB`;
};

const Photos: React.FC = () => {
  const [index, setIndex] = useState<GuestIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  // Selection for download. Kept by id, so it survives changing the filter.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [downloadStarted, setDownloadStarted] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const lastRefresh = useRef(0);
  // Mirrors whether an index is loaded, so `load` can stay stable.
  const hasIndex = useRef(false);

  const load = useCallback(async () => {
    try {
      const data = await fetchGuestIndex();
      hasIndex.current = true;
      setIndex(data);
      setLoadError(null);
    } catch {
      // A failed background refresh keeps the loaded gallery; the cooldown allows a retry.
      if (!hasIndex.current) setLoadError('Não foi possível carregar as fotos. Tente recarregar a página.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Signed URLs expire after two hours; a failing image means it is time to refetch.
  const refreshOnError = useCallback(() => {
    if (Date.now() - lastRefresh.current < REFRESH_COOLDOWN_MS) return;
    lastRefresh.current = Date.now();
    load();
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
  };

  const allShownPicked = shown.length > 0 && shown.every((p) => picked.has(p.id));

  const tooMany = (quality: ZipQuality) => picked.size > MAX_ZIP_PHOTOS[quality];

  const download = (quality: ZipQuality) => {
    if (picked.size === 0 || tooMany(quality)) return;
    // In gallery order, so the zip lists them as the page does.
    downloadPhotosZip(
      (index?.photos ?? []).filter((p) => picked.has(p.id)).map((p) => p.id),
      quality,
    );
    stopPicking();
    setDownloadStarted(quality === 'leve' ? 'fotos-casamento-leve.zip' : 'fotos-casamento.zip');
    setTimeout(() => setDownloadStarted(null), 10_000);
  };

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
              <button
                className="photos-action photos-action-primary"
                disabled={picked.size === 0 || tooMany('original')}
                onClick={() => download('original')}
              >
                Baixar original
              </button>
              <button
                className="photos-action photos-action-primary"
                disabled={picked.size === 0 || tooMany('leve')}
                onClick={() => download('leve')}
              >
                Baixar leve
              </button>
              <button className="photos-action" onClick={stopPicking}>
                Cancelar
              </button>
            </div>
          )}
        </div>
        {picking && picked.size > 0 && (
          <p className="photos-hint">
            Original: qualidade máxima da câmera, cerca de {formatSize(picked.size * AVERAGE_MB.original)}. Leve: 1600
            pixels, boa para celular e redes sociais, cerca de {formatSize(picked.size * AVERAGE_MB.leve)}.
          </p>
        )}
        {picking && tooMany('original') && (
          <p className="photos-error">
            O original vai até {MAX_ZIP_PHOTOS.original} fotos por download
            {tooMany('leve') ? `, e a versão leve até ${MAX_ZIP_PHOTOS.leve}` : ''}.
          </p>
        )}
        {downloadStarted && (
          <p className="photos-hint">
            O download começa em instantes. Acompanhe pelo navegador: o arquivo {downloadStarted} vai chegando aos poucos.
          </p>
        )}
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
