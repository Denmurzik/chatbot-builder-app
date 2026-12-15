import { timingSafeEqual } from 'node:crypto';
import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { webhookSecret } from '../common/webhook-secret';
import { TelegramChannelAdapter } from './telegram-channel.adapter';
import type { TelegramUpdate } from './update-mapper';

const SECRET_HEADER = 'x-telegram-bot-api-secret-token';

function secretsEqual(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Публичный контроллер webhook Telegram; маршрут вне префикса /api
@Controller('webhook/telegram')
export class TelegramWebhookController {
  constructor(private readonly adapter: TelegramChannelAdapter) {}

  // Секрет проверяется первым — до обращения к БД и адаптеру (401 даже для неизвестного бота)
  @Post(':botId')
  @HttpCode(200)
  async receive(
    @Param('botId') botId: string,
    @Body() body: unknown,
    @Headers(SECRET_HEADER) secret?: string,
  ): Promise<{ ok: true }> {
    if (!secretsEqual(secret, webhookSecret(botId))) {
      throw new UnauthorizedException();
    }
    if (
      !body ||
      typeof body !== 'object' ||
      typeof (body as { update_id?: unknown }).update_id !== 'number'
    ) {
      return { ok: true };
    }
    await this.adapter.handleWebhook(botId, body as TelegramUpdate);
    return { ok: true };
  }
}
