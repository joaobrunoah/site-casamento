import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { FirebaseModule } from '../firebase/firebase.module';
import { FirebaseService } from '../firebase/firebase.service';
import { PhotosController } from './photos.controller';
import { GuestGuard } from './photos.guest.guard';
import { PublicPhotosController } from './photos.public.controller';
import { PhotosService } from './photos.service';

function photosBucketName(): string {
  const name = process.env.PHOTOS_BUCKET;
  if (!name) {
    throw new Error(
      'PHOTOS_BUCKET is not set. The photos module must not fall back to the ' +
        "app's default bucket — that is the gifts bucket, and every signed " +
        'photo URL would 404.',
    );
  }
  return name;
}

@Module({
  imports: [FirebaseModule, AuthModule],
  // Order matters: see PublicPhotosController.
  controllers: [PublicPhotosController, PhotosController],
  providers: [
    GuestGuard,
    {
      provide: PhotosService,
      // Both resolvers stay inside the arrow: they run on first use, not at
      // provider construction. Resolving Firebase eagerly here once took the
      // whole application down, /health included, because FirebaseService is
      // not initialised until onModuleInit.
      useFactory: (firebase: FirebaseService) =>
        new PhotosService(
          () => firebase.getFirestore() as any,
          () => firebase.getStorage().bucket(photosBucketName()) as any,
        ),
      inject: [FirebaseService],
    },
  ],
})
export class PhotosModule {}
