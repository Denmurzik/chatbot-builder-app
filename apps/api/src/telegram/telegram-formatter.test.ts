import { describe, expect, it } from 'vitest';
import {
  parseTelegramChatId,
  TelegramFormatter,
  toInlineKeyboard,
} from './telegram-formatter';

describe('TelegramFormatter', () => {
  const formatter = new TelegramFormatter();

  it('chatId с префиксом tg: и отрицательный id группы превращаются в число', () => {
    expect(parseTelegramChatId('tg:12345')).toBe(12345);
    expect(parseTelegramChatId('tg:-100500')).toBe(-100500);
    expect(parseTelegramChatId('-100500')).toBe(-100500);
    expect(formatter.parseChatId('tg:42')).toBe(42);
  });

  it('некорректный chatId — ошибка', () => {
    expect(() => parseTelegramChatId('web:abc')).toThrow();
    expect(() => formatter.parseChatId('tg:')).toThrow();
    expect(() => formatter.parseChatId('tg:12a')).toThrow();
  });

  it('кнопки вопроса — inline keyboard по одной в ряд', () => {
    const buttons = [
      { label: 'Да', callbackData: 'b1:0' },
      { label: 'Нет', callbackData: 'b1:1' },
    ];
    const expected = [
      [{ text: 'Да', callback_data: 'b1:0' }],
      [{ text: 'Нет', callback_data: 'b1:1' }],
    ];
    expect(toInlineKeyboard(buttons)).toEqual(expected);
    expect(formatter.toInlineKeyboard(buttons)).toEqual(expected);
  });

  it('formatMessage добавляет reply_markup только для question с непустыми кнопками', () => {
    expect(formatter.formatMessage({ kind: 'text', text: 'Привет' })).toEqual({
      text: 'Привет',
    });

    expect(formatter.formatMessage({ kind: 'system', text: 'Ошибка', blockId: 'b1' })).toEqual({
      text: 'Ошибка',
    });

    expect(formatter.formatMessage({ kind: 'question', text: 'Выбор?', buttons: [] })).toEqual({
      text: 'Выбор?',
    });

    expect(
      formatter.formatMessage({
        kind: 'question',
        text: 'Подтвердить?',
        buttons: [{ label: 'Ок', callbackData: 'q1:0' }],
      }),
    ).toEqual({
      text: 'Подтвердить?',
      reply_markup: {
        inline_keyboard: [[{ text: 'Ок', callback_data: 'q1:0' }]],
      },
    });
  });
});
