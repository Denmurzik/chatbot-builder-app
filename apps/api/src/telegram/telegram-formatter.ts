import type { OutgoingButtonLike, OutgoingMessageLike } from '@chatbot/model';
import { Injectable } from '@nestjs/common';

export type TelegramInlineKeyboard = { text: string; callback_data: string }[][];

export interface TelegramFormattedMessage {
  text: string;
  reply_markup?: { inline_keyboard: TelegramInlineKeyboard };
}

// chatId вида `tg:123` (или просто число, включая отрицательные id групп) -> числовой id чата Telegram
export function parseTelegramChatId(chatId: string): number {
  const raw = chatId.startsWith('tg:') ? chatId.slice(3) : chatId;
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Некорректный chatId Telegram: ${chatId}`);
  }
  return Number(raw);
}

// Кнопки вопроса -> inline keyboard, по одной кнопке в ряд
export function toInlineKeyboard(buttons: OutgoingButtonLike[]): TelegramInlineKeyboard {
  return buttons.map((b) => [{ text: b.label, callback_data: b.callbackData }]);
}

// Форматирование исходящих сообщений и идентификаторов чатов для Telegram Bot API
@Injectable()
export class TelegramFormatter {
  parseChatId(chatId: string): number {
    return parseTelegramChatId(chatId);
  }

  toInlineKeyboard(buttons: OutgoingButtonLike[]): TelegramInlineKeyboard {
    return toInlineKeyboard(buttons);
  }

  formatMessage(message: OutgoingMessageLike): TelegramFormattedMessage {
    if (message.kind === 'question' && message.buttons.length > 0) {
      return {
        text: message.text,
        reply_markup: { inline_keyboard: this.toInlineKeyboard(message.buttons) },
      };
    }
    return { text: message.text };
  }
}
