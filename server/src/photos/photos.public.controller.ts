import { BadRequestException, Body, Controller, Get, Headers, NotFoundException, Post, Res } from '@nestjs/common';
import { Response } from 'express';

import { toGuestIndex } from './photos.guest';
import { PhotosService } from './photos.service';
import { GuestIndex } from './photos.types';

/** The zip's ids arrive from a plain form post as "a,b,c", or as a JSON list. */
function asIds(value: unknown): string[] {
  const ids = typeof value === 'string' ? value.split(',').filter(Boolean) : value;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) {
    throw new BadRequestException('ids must be a non-empty list of photo ids');
  }
  return ids as string[];
}

/**
 * The guest photo page. Open to anyone: there is no password.
 *
 * Must be listed before PhotosController in the module: that controller's
 * `GET /photos/:id` would otherwise match `/photos/public` first.
 */
@Controller('photos/public')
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

  /**
   * A zip of the chosen photos (originals, or light versions), streamed as it is built. Posted
   * from a form so the browser saves it with its own download manager.
   */
  @Post('zip')
  async zip(@Body() body: { ids?: unknown; quality?: unknown }, @Res() res: Response): Promise<void> {
    const ids = asIds(body?.ids);
    const quality = body?.quality ?? 'original';
    if (quality !== 'original' && quality !== 'leve') {
      throw new BadRequestException('quality must be "original" or "leve"');
    }
    let files;
    try {
      files = await this.photos.zipFiles(ids, quality);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'invalid request');
    }
    if (files.length === 0) throw new NotFoundException('none of those photos exist');

    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    const name = quality === 'leve' ? 'fotos-casamento-leve.zip' : 'fotos-casamento.zip';
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    try {
      await this.photos.writeZip(files, res);
    } catch {
      // The headers are gone, so the only way to say it failed is to cut the
      // download short; the browser then reports it as failed.
      res.destroy();
    }
  }
}
