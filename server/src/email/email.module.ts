import { Module } from '@nestjs/common';
import { FirebaseModule } from '../firebase/firebase.module';
import { EmailService } from './email.service';

@Module({
  imports: [FirebaseModule],
  providers: [EmailService],
  exports: [EmailService],
})
export class EmailModule {}
