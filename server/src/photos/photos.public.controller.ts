import { Controller, Get, Headers, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';

import { toGuestIndex } from './photos.guest';
import { GuestGuard } from './photos.guest.guard';
import { PhotosService } from './photos.service';
import { GuestIndex } from './photos.types';

/**
 * Must be listed before PhotosController in the module: that controller's
 * `GET /photos/:id` would otherwise match `/photos/public` first.
 */
@Controller('photos/public')
@UseGuards(GuestGuard)
export class PublicPhotosController {
  constructor(private readonly photos: PhotosService) {}

  @Get()
  async index(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GuestIndex | undefined> {
    const guest = toGuestIndex(await this.photos.getIndex());
    const etag = `W/"photos-guest-${this.photos.instanceId}-${guest.version}"`;

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return guest;
  }
}
