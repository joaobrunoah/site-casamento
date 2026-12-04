/** Photos that contain every selected person (AND). No selection keeps everything. */
export function filterByPeople<T extends { peopleIds: string[] }>(photos: T[], selected: string[]): T[] {
  if (selected.length === 0) return photos;
  return photos.filter((photo) => selected.every((id) => photo.peopleIds.includes(id)));
}

export function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/** Name search that ignores accents and case. Unnamed people never match a query. */
export function searchPeople<T extends { name: string | null }>(people: T[], query: string): T[] {
  const q = normalizeText(query);
  if (!q) return people;
  return people.filter((p) => p.name !== null && normalizeText(p.name).includes(q));
}

/** Read `?p=id1,id2`, keeping only ids that still exist. */
export function parseSelection(raw: string | null, known: Set<string>): string[] {
  if (!raw) return [];
  const ids: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && known.has(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function toggleId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
