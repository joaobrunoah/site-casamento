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

describe('GET /photos/public', () => {
  let app: INestApplication;
  const original = process.env.GUEST_PHOTOS_PASSWORD;

  beforeAll(async () => {
    process.env.GUEST_PHOTOS_PASSWORD = 'festa';
    const moduleRef = await Test.createTestingModule({ imports: [PhotosModule] })
      .overrideProvider(FirebaseService)
      .useValue({})
      .overrideProvider(PhotosService)
      .useValue({
        instanceId: 'abc',
        getIndex: jest.fn().mockResolvedValue(adminIndex),
        originalDownloads: jest.fn().mockResolvedValue([{ id: 'ph1', fileName: 'a.jpg', url: 'u' }]),
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (original === undefined) delete process.env.GUEST_PHOTOS_PASSWORD;
    else process.env.GUEST_PHOTOS_PASSWORD = original;
  });

  it('serves the guest index with the right password', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public').set('X-Guest-Pass', 'festa');

    expect(res.status).toBe(200);
    expect(res.body.people).toEqual([]);
    expect(res.body.photos[0].peopleIds).toEqual([]);
    expect(res.headers.etag).toBe('W/"photos-guest-abc-3"');
  });

  it('answers 304 for a client that already has this version', async () => {
    const res = await request(app.getHttpServer())
      .get('/photos/public')
      .set('X-Guest-Pass', 'festa')
      .set('If-None-Match', 'W/"photos-guest-abc-3"');

    expect(res.status).toBe(304);
  });

  it('answers 401 with a wrong password', async () => {
    const res = await request(app.getHttpServer()).get('/photos/public').set('X-Guest-Pass', 'x');
    expect(res.status).toBe(401);
  });

  it('keeps the admin routes behind the admin guard', async () => {
    const res = await request(app.getHttpServer()).get('/photos').set('X-Guest-Pass', 'festa');
    expect(res.status).toBe(401);
  });

  it('signs originals for a guest with the password', async () => {
    const res = await request(app.getHttpServer())
      .post('/photos/public/originals')
      .set('X-Guest-Pass', 'festa')
      .send({ ids: ['ph1'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ files: [{ id: 'ph1', fileName: 'a.jpg', url: 'u' }] });
  });

  it('refuses originals without the password, and a malformed list', async () => {
    const server = app.getHttpServer();
    expect((await request(server).post('/photos/public/originals').send({ ids: ['ph1'] })).status).toBe(401);
    const bad = await request(server).post('/photos/public/originals').set('X-Guest-Pass', 'festa').send({ ids: [] });
    expect(bad.status).toBe(400);
  });
});
