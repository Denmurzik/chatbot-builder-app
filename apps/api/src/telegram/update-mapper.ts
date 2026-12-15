import type { ChatEvent } from '@chatbot/model';
import { Injectable } from '@nestjs/common';
import type { Update } from 'grammy/types';

export type TelegramUpdate = Update;

export interface MappedTelegramUpdate {
  event: ChatEvent;
  jobId: string;
}

const START_PATTERN = /^\/start(?:@\w+)?(?:\s|$)/;

// Строит ChatEvent и jobId из обновления Telegram; неподдерживаемые обновления -> null
export function mapUpdate(botId: string, update: TelegramUpdate): MappedTelegramUpdate | null {
  const jobId = `tg-${botId}-${update.update_id}`;

  if (update.callback_query) {
    const query = update.callback_query;
    const chat = query.message?.chat;
    if (!chat || !query.from || typeof query.data !== 'string') return null;
    const separator = query.data.indexOf(':');
    const sourceBlockId = separator >= 0 ? query.data.slice(0, separator) : query.data;
    return {
      event: {
        type: 'BUTTON_PRESS',
        channel: 'TELEGRAM',
        botId,
        chatId: `tg:${chat.id}`,
        userId: `tg:${query.from.id}`,
        payload: query.data,
        sourceBlockId,
      },
      jobId,
    };
  }

  const message = update.message;
  if (!message?.chat || !message.from) return null;
  const text = message.text;
  const base = {
    channel: 'TELEGRAM' as const,
    botId,
    chatId: `tg:${message.chat.id}`,
    userId: `tg:${message.from.id}`,
  };

  if (text !== undefined && START_PATTERN.test(text)) {
    return { event: { type: 'START_COMMAND', ...base }, jobId };
  }
  // Фото, стикер и прочее без текста — текстовое сообщение с пустым payload
  return { event: { type: 'TEXT_MESSAGE', ...base, payload: text ?? '' }, jobId };
}

// Маппер входящих обновлений Telegram Bot API во внутренние события диалога
@Injectable()
export class TelegramUpdateMapper {
  map(botId: string, update: TelegramUpdate): MappedTelegramUpdate | null {
    return mapUpdate(botId, update);
  }
}
