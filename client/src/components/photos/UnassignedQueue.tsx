import React, { useCallback, useEffect, useState } from 'react';
import {
  AdminFace,
  AdminIndex,
  assignFaces,
  createPerson,
  dismissFaces,
  fetchAdminIndex,
  fetchPhotoLargeUrl,
  fetchUnassignedFaces,
} from '../../utils/photosApi';
import FaceGrid from './FaceGrid';
import PersonPicker from './PersonPicker';

const UnassignedQueue: React.FC = () => {
  const [faces, setFaces] = useState<AdminFace[] | null>(null);
  const [index, setIndex] = useState<AdminIndex | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [list, idx] = await Promise.all([fetchUnassignedFaces(), fetchAdminIndex()]);
    setFaces(list);
    setIndex(idx);
    setSelected(new Set());
  }, []);

  useEffect(() => {
    reload().catch((e: Error) => setError(e.message));
  }, [reload]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error && !faces) return <p className="photos-error">{error}</p>;
  if (!faces || !index) return <p>Carregando rostos...</p>;

  const ids = Array.from(selected);
  const toggle = (faceId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(faceId)) next.delete(faceId);
      else next.add(faceId);
      return next;
    });

  const openPhoto = () => {
    const face = faces.find((f) => f.id === ids[0]);
    const photo = face && index.photos.find((p) => p.id === face.photoId);
    if (!photo) return;
    // Opened synchronously so popup blockers allow it; navigated once the URL is signed.
    const win = window.open('', '_blank');
    fetchPhotoLargeUrl(photo.id)
      .then((url) => {
        if (win) win.location.href = url;
      })
      .catch((e: Error) => {
        win?.close();
        setError(e.message);
      });
  };

  return (
    <>
      <p className="admin-photos-count">
        {faces.length === 0 ? 'Nenhum rosto sem dono. Tudo certo!' : `${faces.length} rostos sem dono`}
      </p>
      {error && <p className="photos-error">{error}</p>}

      {selected.size > 0 && (
        <div className="selection-bar">
          <span>{selected.size} selecionados</span>
          <button disabled={busy} onClick={() => setPicking(true)}>É a pessoa...</button>
          <button disabled={busy} onClick={() => run(() => dismissFaces(ids, true))}>Dispensar</button>
          <button disabled={selected.size !== 1} onClick={openPhoto}>Ver foto</button>
          <button onClick={() => setSelected(new Set())}>Limpar seleção</button>
        </div>
      )}

      <FaceGrid faces={faces} selected={selected} onToggle={toggle} />

      {picking && (
        <PersonPicker
          people={index.people}
          title={`Quem é? (${selected.size} rostos)`}
          allowCreate
          onPick={(personId) => {
            setPicking(false);
            run(() => assignFaces(ids, personId));
          }}
          onCreate={(name) => {
            setPicking(false);
            run(async () => {
              const created = await createPerson(name);
              await assignFaces(ids, created.id);
            });
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
};

export default UnassignedQueue;
