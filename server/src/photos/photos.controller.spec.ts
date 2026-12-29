import { NotFoundException } from '@nestjs/common';
import { PhotosController } from './photos.controller';

function stubService(overrides: Partial<Record<string, any>> = {}) {
  return {
    instanceId: 'abc',
    getIndex: jest.fn().mockResolvedValue({ version: 1, photos: [], people: [] }),
    getPhoto: jest.fn().mockResolvedValue({ id: 'p1', faces: [] }),
    createPerson: jest.fn().mockResolvedValue({ id: 'new', name: 'X', coverUrl: null, photoCount: 0 }),
    renamePerson: jest.fn().mockResolvedValue(undefined),
    assignFace: jest.fn().mockResolvedValue(undefined),
    mergePeople: jest.fn().mockResolvedValue(undefined),
    addPersonToPhoto: jest.fn().mockResolvedValue('face123'),
    setHidden: jest.fn().mockResolvedValue(undefined),
    setCover: jest.fn().mockResolvedValue(undefined),
    assignFaces: jest.fn().mockResolvedValue(undefined),
    dismissFaces: jest.fn().mockResolvedValue(undefined),
    listPersonFaces: jest.fn().mockResolvedValue([{ id: 'f1' }]),
    listUnassignedFaces: jest.fn().mockResolvedValue([{ id: 'f2' }]),
    ...overrides,
  } as any;
}

describe('PhotosController', () => {
  function fakeRes() {
    const headers: Record<string, string> = {};
    return {
      headers,
      statusCode: 200,
      setHeader(k: string, v: string) { headers[k.toLowerCase()] = v; },
      status(code: number) { this.statusCode = code; return this; },
    } as any;
  }

  it('returns the index and stamps an ETag from its version', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index(undefined, res);

    expect(body).toEqual({ version: 1, photos: [], people: [] });
    expect(res.headers.etag).toBe('W/"photos-abc-1"');
  });

  it('serves the people list without the photos', async () => {
    const people = [{ id: 'alice', name: 'Alice' }];
    const service = stubService({
      getIndex: jest.fn().mockResolvedValue({ version: 3, photos: [{ id: 'p1' }], people }),
    });
    const res = fakeRes();

    const body = await new PhotosController(service).people(undefined, res);

    expect(body).toEqual({ version: 3, people });
    expect(res.headers.etag).toBe('W/"people-abc-3"');
  });

  it('answers 304 for an unchanged people list', async () => {
    const res = fakeRes();

    const body = await new PhotosController(stubService()).people('W/"people-abc-1"', res);

    expect(body).toBeUndefined();
    expect(res.statusCode).toBe(304);
  });

  it('answers 304 when the client already has that version', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-abc-1"', res);

    expect(body).toBeUndefined();
    expect(res.statusCode).toBe(304);
    expect(service.getIndex).toHaveBeenCalled();
  });

  it('re-sends the body when the version has moved on', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-abc-0"', res);

    expect(body).not.toBeUndefined();
    expect(res.statusCode).toBe(200);
  });

  it('treats an empty personId as a detach', async () => {
    const service = stubService();
    await new PhotosController(service).assign('f1', { personId: '' });
    await new PhotosController(service).assignMany({ faceIds: ['f1'], personId: '' });
    expect(service.assignFace).toHaveBeenCalledWith('f1', null);
    expect(service.assignFaces).toHaveBeenCalledWith(['f1'], null);
  });

  it('404s for a photo that does not exist', async () => {
    const service = stubService({ getPhoto: jest.fn().mockResolvedValue(null) });
    await expect(new PhotosController(service).photo('gone')).rejects.toThrow(NotFoundException);
  });

  it('passes a cover choice through', async () => {
    const service = stubService();
    await new PhotosController(service).rename('alice', { coverFaceId: 'f1' });
    expect(service.setCover).toHaveBeenCalledWith('alice', 'f1');
    expect(service.renamePerson).not.toHaveBeenCalled();
  });

  it('passes a rename through', async () => {
    const service = stubService();
    await new PhotosController(service).rename('alice', { name: 'Tia Alice' });
    expect(service.renamePerson).toHaveBeenCalledWith('alice', 'Tia Alice');
  });

  it('passes a detach through as a null personId', async () => {
    const service = stubService();
    await new PhotosController(service).assign('f1', { personId: null });
    expect(service.assignFace).toHaveBeenCalledWith('f1', null);
  });

  it('passes a merge through', async () => {
    const service = stubService();
    await new PhotosController(service).merge({ sourceId: 'bob', targetId: 'alice' });
    expect(service.mergePeople).toHaveBeenCalledWith('bob', 'alice');
  });

  it('returns the new face id when adding a person to a photo', async () => {
    const service = stubService();
    expect(await new PhotosController(service).addPerson('p1', { personId: 'bob' })).toEqual({
      faceId: 'face123',
    });
  });

  it('turns a service error into a 400 rather than a 500', async () => {
    const service = stubService({
      mergePeople: jest.fn().mockRejectedValue(new Error('cannot merge a person into themselves')),
    });
    await expect(
      new PhotosController(service).merge({ sourceId: 'a', targetId: 'a' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('hides a person through PATCH', async () => {
    const service = stubService();
    await new PhotosController(service).rename('alice', { hidden: true });
    expect(service.setHidden).toHaveBeenCalledWith('alice', true);
    expect(service.renamePerson).not.toHaveBeenCalled();
  });

  it('refuses a PATCH with nothing to change', async () => {
    const service = stubService();
    await expect(new PhotosController(service).rename('alice', {})).rejects.toMatchObject({ status: 400 });
  });

  it('assigns many faces', async () => {
    const service = stubService();
    await new PhotosController(service).assignMany({ faceIds: ['f1', 'f2'], personId: 'bob' });
    expect(service.assignFaces).toHaveBeenCalledWith(['f1', 'f2'], 'bob');
  });

  it('refuses a faceIds that is not a list of strings', async () => {
    const service = stubService();
    await expect(
      new PhotosController(service).assignMany({ faceIds: 'f1' as any, personId: 'bob' }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('dismisses faces', async () => {
    const service = stubService();
    await new PhotosController(service).dismiss({ faceIds: ['f1'], dismissed: true });
    expect(service.dismissFaces).toHaveBeenCalledWith(['f1'], true);
  });

  it('refuses a dismiss without a boolean', async () => {
    const service = stubService();
    await expect(
      new PhotosController(service).dismiss({ faceIds: ['f1'] } as any),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("lists a person's faces", async () => {
    const service = stubService();
    expect(await new PhotosController(service).personFaces('alice')).toEqual({ faces: [{ id: 'f1' }] });
  });

  it('lists the unassigned queue', async () => {
    const service = stubService();
    expect(await new PhotosController(service).unassigned()).toEqual({ faces: [{ id: 'f2' }] });
  });
});
