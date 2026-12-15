import { Module } from '@nestjs/common';
import { ChannelBaseModule } from '../channel-base/channel-base.module';
import { VK_ADMIN_ADAPTER } from '../common/messenger-admin.port';
import { VkApiClient } from './vk-api.client';
import { VkChannelAdapter } from './vk-channel.adapter';
import { VkFormatter } from './vk-formatter';
import { VkPollingService } from './vk-polling.service';
import { VkUpdateMapper } from './vk-update-mapper';
import { VkWebhookController } from './vk-webhook.controller';

// Модуль канала ВКонтакте: Callback API, Bots Long Poll, исходящая доставка и администрирование
@Module({
  imports: [ChannelBaseModule],
  controllers: [VkWebhookController],
  providers: [
    VkApiClient,
    VkFormatter,
    VkUpdateMapper,
    VkChannelAdapter,
    VkPollingService,
    { provide: VK_ADMIN_ADAPTER, useExisting: VkChannelAdapter },
  ],
  exports: [VK_ADMIN_ADAPTER, VkChannelAdapter, VkApiClient, VkPollingService],
})
export class VkModule {}
