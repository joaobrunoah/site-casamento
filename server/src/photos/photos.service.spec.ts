import { PhotosService } from './photos.service';

describe('PhotosService', () => {
  it('gives every instance its own id so ETags differ across restarts', () => {
    const make = () => new PhotosService(() => ({}) as any, () => ({}) as any);
    expect(make().instanceId).not.toBe(make().instanceId);
  });
});
