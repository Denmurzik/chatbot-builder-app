import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ChannelBaseModule } from '../channel-base/channel-base.module';
import { PreviewChannelAdapter } from './preview-channel.adapter';
import { PreviewCleanupService } from './preview-cleanup.service';
import { PreviewGateway } from './preview.gateway';

// Модуль превью сценария: Socket.IO-шлюз, адаптер канала превью и очистка старых контекстов (UC-A-20…A-23)
@Module({
  imports: [AuthModule, ChannelBaseModule],
  providers: [PreviewCleanupService, PreviewChannelAdapter, PreviewGateway],
  exports: [PreviewChannelAdapter, PreviewCleanupService],
})
export class PreviewModule {}
