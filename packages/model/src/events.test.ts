import { describe, expect, it } from 'vitest';
import {
  channelTypeSchema,
  chatEventSchema,
  outboundDeliverySchema,
  parsePreviewChatId,
  resolveChannelType,
  toDbChannel,
} from './events';

describe('channelTypeSchema и конвертация каналов', () => {
  it('принимает TELEGRAM, VK, PREVIEW и отклоняет MESSENGER', () => {
    expect(channelTypeSchema.parse('TELEGRAM')).toBe('TELEGRAM');
    expect(channelTypeSchema.parse('VK')).toBe('VK');
    expect(channelTypeSchema.parse('PREVIEW')).toBe('PREVIEW');
    expect(() => channelTypeSchema.parse('MESSENGER')).toThrow();
  });

  it('toDbChannel приводит TELEGRAM/VK к MESSENGER, а PREVIEW оставляет PREVIEW', () => {
    expect(toDbChannel('TELEGRAM')).toBe('MESSENGER');
    expect(toDbChannel('VK')).toBe('MESSENGER');
    expect(toDbChannel('MESSENGER')).toBe('MESSENGER');
    expect(toDbChannel('PREVIEW')).toBe('PREVIEW');
  });

  it('resolveChannelType восстанавливает конкретный канал из БД и chatId', () => {
    expect(resolveChannelType('PREVIEW', 'preview:p:s')).toBe('PREVIEW');
    expect(resolveChannelType('TELEGRAM', '12345')).toBe('TELEGRAM');
    expect(resolveChannelType('VK', 'vk:999')).toBe('VK');
    expect(resolveChannelType('MESSENGER', 'vk:999')).toBe('VK');
    expect(resolveChannelType('MESSENGER', '12345')).toBe('TELEGRAM');
  });

  it('chatEventSchema требует ChannelType', () => {
    const valid = chatEventSchema.parse({
      type: 'TEXT_MESSAGE',
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: '12345',
      userId: 'u-1',
      payload: 'привет',
    });
    expect(valid.channel).toBe('TELEGRAM');

    expect(() =>
      chatEventSchema.parse({
        type: 'TEXT_MESSAGE',
        channel: 'MESSENGER',
        botId: 'bot-1',
        chatId: '12345',
        userId: 'u-1',
      }),
    ).toThrow();
  });
});

describe('outboundDeliverySchema', () => {
  it('принимает корректные доставки для TELEGRAM, VK и PREVIEW', () => {
    const tg = outboundDeliverySchema.parse({
      channel: 'TELEGRAM',
      botId: 'bot-1',
      chatId: '100',
      messages: [
        { kind: 'text', text: 'Привет' },
        {
          kind: 'question',
          text: 'Выберите:',
          buttons: [{ label: 'Да', callbackData: 'yes' }],
        },
        { kind: 'system', text: 'Инфо', blockId: 'b-1' },
      ],
    });
    expect(tg.channel).toBe('TELEGRAM');

    const vk = outboundDeliverySchema.parse({
      channel: 'VK',
      botId: 'bot-2',
      chatId: 'vk:200',
      messages: [{ kind: 'text', text: 'Здравствуйте' }],
    });
    expect(vk.channel).toBe('VK');

    const preview = outboundDeliverySchema.parse({
      channel: 'PREVIEW',
      botId: null,
      chatId: 'preview:p:s',
      events: [
        { type: 'message', message: { kind: 'text', text: 'Ответ' } },
        { type: 'currentBlock', blockId: 'b-2' },
        { type: 'variables', variables: { name: 'Анна' } },
        { type: 'system', text: 'Готово', blockId: null },
      ],
    });
    expect(preview.channel).toBe('PREVIEW');
  });

  it('отклоняет пустые messages/events и несоответствие botId', () => {
    expect(() =>
      outboundDeliverySchema.parse({
        channel: 'TELEGRAM',
        botId: 'bot-1',
        chatId: '100',
        messages: [],
      }),
    ).toThrow();

    expect(() =>
      outboundDeliverySchema.parse({
        channel: 'VK',
        botId: 'bot-2',
        chatId: 'vk:200',
        messages: [],
      }),
    ).toThrow();

    expect(() =>
      outboundDeliverySchema.parse({
        channel: 'PREVIEW',
        botId: null,
        chatId: 'preview:p:s',
        events: [],
      }),
    ).toThrow();

    expect(() =>
      outboundDeliverySchema.parse({
        channel: 'PREVIEW',
        botId: 'bot-1',
        chatId: 'preview:p:s',
        events: [{ type: 'currentBlock', blockId: null }],
      }),
    ).toThrow();

    expect(() =>
      outboundDeliverySchema.parse({
        channel: 'TELEGRAM',
        botId: null,
        chatId: '100',
        messages: [{ kind: 'text', text: 'x' }],
      }),
    ).toThrow();
  });
});

describe('parsePreviewChatId', () => {
  it('разбирает корректный chatId превью', () => {
    expect(parsePreviewChatId('preview:proj-1:sess-1')).toEqual({
      projectId: 'proj-1',
      sessionId: 'sess-1',
    });
  });

  it('возвращает null без префикса preview:', () => {
    expect(parsePreviewChatId('')).toBeNull();
    expect(parsePreviewChatId('tg:12345')).toBeNull();
    expect(parsePreviewChatId('proj:sess')).toBeNull();
  });

  it('возвращает null при пустом projectId или sessionId', () => {
    expect(parsePreviewChatId('preview::s')).toBeNull();
    expect(parsePreviewChatId('preview:p:')).toBeNull();
    expect(parsePreviewChatId('preview:onlyone')).toBeNull();
    expect(parsePreviewChatId('preview:')).toBeNull();
  });

  it('сохраняет двоеточия внутри sessionId (разделение по первому `:` после префикса)', () => {
    expect(parsePreviewChatId('preview:p:s:x')).toEqual({
      projectId: 'p',
      sessionId: 's:x',
    });
  });
});
