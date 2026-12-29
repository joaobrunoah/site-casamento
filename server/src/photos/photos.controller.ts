import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Patch,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';

import { AuthGuard } from '../auth/auth.guard';
import { PhotosService } from './photos.service';
import { PersonSummary, PhotoDetail, PhotoIndex } from './photos.types';

/** Invalid input reaches us as a thrown Error; surface it as 400, not 500. */
async function asBadRequest<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new BadRequestException(
      error instanceof Error ? error.message : 'invalid request',
    );
  }
}

function asIdList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some((v) => typeof v !== 'string')) {
    throw new Error('faceIds must be a non-empty list of ids');
  }
  return value as string[];
}

@Controller('photos')
@UseGuards(AuthGuard)
export class PhotosController {
  constructor(private readonly photos: PhotosService) {}

  @Get()
  async index(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PhotoIndex | undefined> {
    const index = await this.photos.getIndex();
    const etag = `W/"photos-${this.photos.instanceId}-${index.version}"`;

    // The index is ~520KB. A signed URL lives twice as long as the cache that
    // produced it, so anything a client still has cached is still valid.
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return index;
  }

  /** The people list alone: the admin's people screens need no photos, and
   *  the full index is mostly photo entries with two signed URLs each. */
  @Get('people')
  async people(
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ version: number; people: PersonSummary[] } | undefined> {
    const index = await this.photos.getIndex();
    const etag = `W/"people-${this.photos.instanceId}-${index.version}"`;

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, must-revalidate');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return { version: index.version, people: index.people };
  }

  @Post('people')
  createPerson(@Body() body: { name?: string }): Promise<PersonSummary> {
    return asBadRequest(() => this.photos.createPerson(body?.name ?? ''));
  }

  @Post('people/merge')
  async merge(@Body() body: { sourceId?: string; targetId?: string }) {
    await asBadRequest(() =>
      this.photos.mergePeople(body?.sourceId ?? '', body?.targetId ?? ''),
    );
    return { success: true };
  }

  @Patch('people/:id')
  async rename(
    @Param('id') id: string,
    @Body() body: { name?: string; hidden?: boolean; coverFaceId?: string },
  ) {
    await asBadRequest(async () => {
      const hasName = typeof body?.name === 'string';
      const hasHidden = typeof body?.hidden === 'boolean';
      const hasCover = typeof body?.coverFaceId === 'string' && body.coverFaceId !== '';
      if (!hasName && !hasHidden && !hasCover) throw new Error('nothing to update');
      if (hasName) await this.photos.renamePerson(id, body.name!);
      if (hasHidden) await this.photos.setHidden(id, body.hidden!);
      if (hasCover) await this.photos.setCover(id, body.coverFaceId!);
    });
    return { success: true };
  }

  @Get('people/:id/faces')
  async personFaces(@Param('id') id: string) {
    return { faces: await asBadRequest(() => this.photos.listPersonFaces(id)) };
  }

  @Get('faces/unassigned')
  async unassigned() {
    return { faces: await this.photos.listUnassignedFaces() };
  }

  @Post('faces/assign')
  async assignMany(@Body() body: { faceIds?: string[]; personId?: string | null }) {
    await asBadRequest(() =>
      this.photos.assignFaces(asIdList(body?.faceIds), body?.personId || null),
    );
    return { success: true };
  }

  @Post('faces/dismiss')
  async dismiss(@Body() body: { faceIds?: string[]; dismissed?: boolean }) {
    await asBadRequest(async () => {
      if (typeof body?.dismissed !== 'boolean') throw new Error('dismissed must be true or false');
      await this.photos.dismissFaces(asIdList(body.faceIds), body.dismissed);
    });
    return { success: true };
  }

  @Patch('faces/:id')
  async assign(@Param('id') id: string, @Body() body: { personId?: string | null }) {
    await asBadRequest(() => this.photos.assignFace(id, body?.personId || null));
    return { success: true };
  }

  @Post(':id/people')
  async addPerson(@Param('id') id: string, @Body() body: { personId?: string }) {
    const faceId = await asBadRequest(() =>
      this.photos.addPersonToPhoto(id, body?.personId ?? ''),
    );
    return { faceId };
  }

  // Declared last: a bare ':id' would otherwise swallow 'people' and 'faces'.
  @Get(':id')
  async photo(@Param('id') id: string): Promise<PhotoDetail> {
    const detail = await this.photos.getPhoto(id);
    if (!detail) throw new NotFoundException(`no photo ${id}`);
    return detail;
  }
}
