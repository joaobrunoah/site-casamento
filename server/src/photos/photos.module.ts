import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { FirebaseModule } from '../firebase/firebase.module';
import { FirebaseService } from '../firebase/firebase.service';
import { PhotosController } from './photos.controller';
import { PhotosService } from './photos.service';

@Module({
  imports: [FirebaseModule, AuthModule],
  controllers: [PhotosController],
  providers: [
    {
      provide: PhotosService,
      useFactory: (firebase: FirebaseService) =>
        new PhotosService(
          () => firebase.getFirestore() as any,
          () => firebase.getStorage().bucket() as any,
        ),
      inject: [FirebaseService],
    },
  ],
})
export class PhotosModule {}
