import { NotFoundException } from '@nestjs/common';
import { PhotosController } from './photos.controller';

function stubService(overrides: Partial<Record<string, any>> = {}) {
  return {
    getIndex: jest.fn().mockResolvedValue({ version: 1, photos: [], people: [] }),
    getPhoto: jest.fn().mockResolvedValue({ id: 'p1', faces: [] }),
    createPerson: jest.fn().mockResolvedValue({ id: 'new', name: 'X', coverUrl: null, photoCount: 0 }),
    renamePerson: jest.fn().mockResolvedValue(undefined),
    assignFace: jest.fn().mockResolvedValue(undefined),
    mergePeople: jest.fn().mockResolvedValue(undefined),
    addPersonToPhoto: jest.fn().mockResolvedValue('face123'),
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
    expect(res.headers.etag).toBe('W/"photos-1"');
  });

  it('answers 304 when the client already has that version', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-1"', res);

    expect(body).toBeUndefined();
    expect(res.statusCode).toBe(304);
    expect(service.getIndex).toHaveBeenCalled();
  });

  it('re-sends the body when the version has moved on', async () => {
    const service = stubService();
    const res = fakeRes();

    const body = await new PhotosController(service).index('W/"photos-0"', res);

    expect(body).not.toBeUndefined();
    expect(res.statusCode).toBe(200);
  });

  it('404s for a photo that does not exist', async () => {
    const service = stubService({ getPhoto: jest.fn().mockResolvedValue(null) });
    await expect(new PhotosController(service).photo('gone')).rejects.toThrow(NotFoundException);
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
});
