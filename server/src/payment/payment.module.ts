import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EmailModule } from '../email/email.module';
import { PaymentController } from './payment.controller';
import { PaymentService } from './payment.service';

@Module({
  imports: [AuthModule, EmailModule],
  controllers: [PaymentController],
  providers: [PaymentService],
})
export class PaymentModule {}
