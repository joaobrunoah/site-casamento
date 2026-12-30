import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { FirebaseService } from '../firebase/firebase.service';
import { PhotosModule } from './photos.module';
import { PhotosService } from './photos.service';

const adminIndex = {
  version: 3,
  photos: [{ id: 'ph1', thumbUrl: 't', largeUrl: 'l', width: 1, height: 1, takenAt: null, peopleIds: ['secret'] }],
  people: [{ id: 'secret', name: 'Segredo', coverUrl: 'c', photoCount: 1, hidden: true, named: true }],
};

describe('/photos/public', () => {
  let app: INestApplication;
  const writeZip = jest.fn(async (_files: unknown, out: NodeJS.WritableStream) => {
    out.end('PKzip');
  });
  const zipFiles = jest.fn(async (ids: string[], _quality: string) =>
    ids.filter((id) => id !== 'ghost').map((id) => ({ id, fileName: `${id}.jpg`, path: `o/${id}` })),
  );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PhotosModule] })
      .overrideProvider(FirebaseService)
      .useValue({})
      .overrideProvider(PhotosService)
      .useValue({ instanceId: 'abc', getIndex: jest.fn().mockResolvedValue(adminIndex), zipFiles, writeZip })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => app.close());

  it('serves the guest index to anyone, without hidden people', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public');
    expect(res.status).toBe(200);
    expect(res.body.people).toEqual([]);
    expect(res.body.photos[0].peopleIds).toEqual([]);
  });

  it('answers 304 for a client that already has this version', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public').set('If-None-Match', 'W/"photos-guest-abc-3"');
    expect(res.status).toBe(304);
  });

  it('keeps the admin routes behind the admin guard', async () => {
    const res = await request(app.getHttpServer()).get('/photos');
    expect(res.status).toBe(401);
  });

  it('streams a zip for ids posted from a form', async () => {
    const res = await request(app.getHttpServer())
      .post('/photos/public/zip')
      .type('form')
      .send({ ids: 'ph1,ph2' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('fotos-casamento.zip');
    expect(zipFiles).toHaveBeenLastCalledWith(['ph1', 'ph2'], 'original');
  });

  it('zips the light versions when asked', async () => {
    const res = await request(app.getHttpServer())
      .post('/photos/public/zip')
      .type('form')
      .send({ ids: 'ph1', quality: 'leve' });

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('fotos-casamento-leve.zip');
    expect(zipFiles).toHaveBeenLastCalledWith(['ph1'], 'leve');
  });

  it('refuses an unknown quality', async () => {
    const res = await request(app.getHttpServer()).post('/photos/public/zip').type('form').send({ ids: 'ph1', quality: 'max' });
    expect(res.status).toBe(400);
  });

  it('refuses an empty list, and answers 404 when no photo exists', async () => {
    const server = app.getHttpServer();
    expect((await request(server).post('/photos/public/zip').type('form').send({ ids: '' })).status).toBe(400);
    expect((await request(server).post('/photos/public/zip').send({ ids: ['ghost'] })).status).toBe(404);
  });
});
