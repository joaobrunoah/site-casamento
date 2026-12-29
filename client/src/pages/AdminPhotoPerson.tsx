import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import FaceAvatar from '../components/photos/FaceAvatar';
import FaceGrid from '../components/photos/FaceGrid';
import PersonPicker from '../components/photos/PersonPicker';
import {
  AdminFace,
  AdminPeople,
  assignFaces,
  createPerson,
  fetchAdminPeople,
  fetchPersonFaces,
  mergePeople,
  updatePerson,
} from '../utils/photosApi';
import './AdminGifts.css';
import './AdminPhotos.css';

type Picking = null | 'merge' | 'move';

const AdminPhotoPerson: React.FC = () => {
  const { isAuthenticated } = useAuth();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [index, setIndex] = useState<AdminPeople | null>(null);
  const [faces, setFaces] = useState<AdminFace[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  const [picking, setPicking] = useState<Picking>(null);
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [idx, list] = await Promise.all([fetchAdminPeople(), fetchPersonFaces(id)]);
    setIndex(idx);
    setFaces(list);
    setSelected(new Set());
    setName(idx.people.find((p) => p.id === id)?.name ?? '');
  }, [id]);

  useEffect(() => {
    if (isAuthenticated) reload().catch((e: Error) => setError(e.message));
  }, [isAuthenticated, reload]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!isAuthenticated) return <Navigate to="/admin/login" replace />;
  if (error && !index) return <div className="admin-gifts"><p className="photos-error">{error}</p></div>;
  if (!index || !faces) return <div className="admin-gifts"><p>Carregando...</p></div>;

  const person = index.people.find((p) => p.id === id);
  if (!person) return <div className="admin-gifts"><p>Pessoa não encontrada.</p><Link to="/admin/fotos">Voltar</Link></div>;

  const toggle = (faceId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(faceId)) next.delete(faceId);
      else next.add(faceId);
      return next;
    });

  const saveName = () => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === person.name) return;
    run(async () => {
      await updatePerson(id, { name: trimmed });
      patchPerson({ name: trimmed });
    });
  };

  /** A rename or a hide changes only this person, so there is no need to
   *  fetch the whole index and every face again. */
  const patchPerson = (changes: { name?: string; hidden?: boolean; coverUrl?: string | null }) =>
    setIndex((prev) =>
      prev && {
        ...prev,
        people: prev.people.map((p) =>
          p.id === id
            ? { ...p, ...changes, named: changes.name !== undefined ? !/^Pessoa \d+$/.test(changes.name) : p.named }
            : p,
        ),
      },
    );

  const moveTo = (personId: string) => {
    setPicking(null);
    return run(async () => {
      await assignFaces(Array.from(selected), personId);
      await reload();
    });
  };

  const target = mergeTarget ? index.people.find((p) => p.id === mergeTarget) : null;

  // The cover is one face's crop, so it can be chosen only with one face selected.
  const onlySelected = selected.size === 1 ? faces.find((f) => selected.has(f.id)) : undefined;
  const coverCandidate = onlySelected?.cropUrl ? onlySelected : undefined;

  return (
    <div className="admin-gifts admin-photos">
      <Link to="/admin/fotos" className="admin-photos-back">← Pessoas</Link>

      <div className="person-header">
        <FaceAvatar url={person.coverUrl} name={person.name} size={96} />
        <div className="person-header-fields">
          <input
            className="person-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            aria-label="Nome"
          />
          <label className="person-hidden-toggle">
            <input
              type="checkbox"
              checked={person.hidden}
              disabled={busy}
              onChange={(e) =>
                run(async () => {
                  const hidden = e.target.checked;
                  await updatePerson(id, { hidden });
                  patchPerson({ hidden });
                })
              }
            />
            Ocultar para visitantes
          </label>
          <span>{person.photoCount} fotos · {faces.length} rostos</span>
        </div>
        <button className="add-gift-button" disabled={busy} onClick={() => setPicking('merge')}>
          Juntar com...
        </button>
      </div>

      {target && (
        <div className="merge-confirm">
          <p>
            Juntar <strong>{person.name}</strong> em <strong>{target.name}</strong>? Todos os rostos passam para{' '}
            {target.name} e {person.name} deixa de existir. <strong>Não dá para desfazer.</strong>
          </p>
          <button
            className="bulk-delete-confirm-button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await mergePeople(id, target.id);
                setMergeTarget(null);
                navigate(`/admin/fotos/pessoas/${target.id}`);
              })
            }
          >
            Juntar
          </button>
          <button className="bulk-delete-cancel-button" onClick={() => setMergeTarget(null)}>
            Cancelar
          </button>
        </div>
      )}

      {error && <p className="photos-error">{error}</p>}

      {selected.size > 0 && (
        <div className="selection-bar">
          <span>{selected.size} selecionados</span>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await assignFaces(Array.from(selected), null);
                await reload();
              })
            }
          >
            Remover desta pessoa
          </button>
          <button disabled={busy} onClick={() => setPicking('move')}>Mover para...</button>
          {coverCandidate && (
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await updatePerson(id, { coverFaceId: coverCandidate.id });
                  patchPerson({ coverUrl: coverCandidate.cropUrl });
                  setSelected(new Set());
                })
              }
            >
              Usar como capa
            </button>
          )}
          <button onClick={() => setSelected(new Set())}>Limpar seleção</button>
        </div>
      )}

      <FaceGrid key={id} faces={faces} selected={selected} onToggle={toggle} />

      {picking === 'merge' && (
        <PersonPicker
          people={index.people}
          excludeId={id}
          title={`Juntar ${person.name} com...`}
          onPick={(targetId) => {
            setPicking(null);
            setMergeTarget(targetId);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {picking === 'move' && (
        <PersonPicker
          people={index.people}
          excludeId={id}
          title={`Mover ${selected.size} rostos para...`}
          allowCreate
          onPick={moveTo}
          onCreate={(newName) => {
            setPicking(null);
            return run(async () => {
              const created = await createPerson(newName);
              await assignFaces(Array.from(selected), created.id);
              await reload();
            });
          }}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
};

export default AdminPhotoPerson;
