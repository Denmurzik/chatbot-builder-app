import { Module } from '@nestjs/common';
import { ChannelBaseModule } from '../channel-base/channel-base.module';
import { TELEGRAM_ADMIN_ADAPTER } from '../common/messenger-admin.port';
import { TelegramApiFactory } from './telegram-api.factory';
import { TelegramChannelAdapter } from './telegram-channel.adapter';
import { TelegramFormatter } from './telegram-formatter';
import { TelegramPollingService } from './telegram-polling.service';
import { TelegramWebhookController } from './telegram-webhook.controller';
import { TelegramWebhookService } from './telegram-webhook.service';
import { TelegramUpdateMapper } from './update-mapper';

// Модуль канала Telegram: webhook/polling, форматирование, исходящая доставка и админ-порт
@Module({
  imports: [ChannelBaseModule],
  controllers: [TelegramWebhookController],
  providers: [
    TelegramApiFactory,
    TelegramWebhookService,
    TelegramFormatter,
    TelegramUpdateMapper,
    TelegramChannelAdapter,
    TelegramPollingService,
    { provide: TELEGRAM_ADMIN_ADAPTER, useExisting: TelegramChannelAdapter },
  ],
  exports: [TELEGRAM_ADMIN_ADAPTER, TelegramChannelAdapter, TelegramApiFactory],
})
export class TelegramModule {}
