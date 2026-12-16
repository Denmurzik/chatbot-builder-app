import { z } from 'zod';

// Типы событий, поступающих в движок диалогов
export const EVENT_TYPES = [
  'START_COMMAND',
  'TEXT_MESSAGE',
  'BUTTON_PRESS',
  'RESPONSE_RECEIVED',
  'REQUEST_FAILED',
  'VERSION_PUBLISHED',
] as const;

export const eventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof eventTypeSchema>;

// Типы каналов взаимодействия (входящие события и исходящая очередь)
export const CHANNEL_TYPES = ['TELEGRAM', 'VK', 'PREVIEW'] as const;

export const channelTypeSchema = z.enum(CHANNEL_TYPES);
export type ChannelType = z.infer<typeof channelTypeSchema>;

// Канал взаимодействия в БД (совместимость с Prisma enum DialogContext.channel)
export const CHANNELS = ['MESSENGER', 'PREVIEW'] as const;

export const channelSchema = z.enum(CHANNELS);
export type Channel = z.infer<typeof channelSchema>;

// Приводит тип канала к значению Prisma enum DialogContext.channel
export function toDbChannel(channel: ChannelType | Channel): Channel {
  return channel === 'PREVIEW' ? 'PREVIEW' : 'MESSENGER';
}

// Восстанавливает конкретный тип канала из значения БД и chatId
export function resolveChannelType(
  channel: ChannelType | Channel,
  chatId: string,
): ChannelType {
  if (channel === 'PREVIEW') return 'PREVIEW';
  if (channel === 'TELEGRAM' || channel === 'VK') return channel;
  return chatId.startsWith('vk:') ? 'VK' : 'TELEGRAM';
}

// Состояния конечного автомата диалога
export const DIALOG_STATES = [
  'RUNNING',
  'WAITING_USER',
  'WAITING_EXTERNAL',
  'SUSPENDED',
  'FINISHED',
] as const;

export const dialogStateSchema = z.enum(DIALOG_STATES);
export type DialogState = z.infer<typeof dialogStateSchema>;

// Входящее событие диалога (кладётся в очередь и передаётся в DialogEngine)
export const chatEventSchema = z.object({
  type: eventTypeSchema,
  channel: channelTypeSchema,
  botId: z.string().nullable(),
  chatId: z.string(),
  userId: z.string(),
  payload: z.string().optional(),
  sourceBlockId: z.string().optional(),
  requestId: z.string().optional(),
});

export type ChatEvent = z.infer<typeof chatEventSchema>;

// Zod-схемы исходящих сообщений, событий превью и заданий исходящей очереди
export const outgoingButtonSchema = z.object({
  label: z.string(),
  callbackData: z.string(),
});

export const outgoingMessageSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({
    kind: z.literal('question'),
    text: z.string(),
    buttons: z.array(outgoingButtonSchema),
  }),
  z.object({
    kind: z.literal('system'),
    text: z.string(),
    blockId: z.string().nullable().optional(),
  }),
]);

export const previewEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('message'), message: outgoingMessageSchema }),
  z.object({ type: z.literal('currentBlock'), blockId: z.string().nullable() }),
  z.object({ type: z.literal('variables'), variables: z.record(z.string(), z.string()) }),
  z.object({
    type: z.literal('system'),
    text: z.string(),
    blockId: z.string().nullable(),
  }),
]);

export const outboundDeliverySchema = z.discriminatedUnion('channel', [
  z.object({
    channel: z.literal('TELEGRAM'),
    botId: z.string(),
    chatId: z.string(),
    messages: z.array(outgoingMessageSchema).min(1),
  }),
  z.object({
    channel: z.literal('VK'),
    botId: z.string(),
    chatId: z.string(),
    messages: z.array(outgoingMessageSchema).min(1),
  }),
  z.object({
    channel: z.literal('PREVIEW'),
    botId: z.null(),
    chatId: z.string(),
    events: z.array(previewEventSchema).min(1),
  }),
]);

export type OutboundDelivery = z.infer<typeof outboundDeliverySchema>;

// Кнопка вопроса в исходящем сообщении (совместима с OutgoingButton из engine-core)
export interface OutgoingButtonLike {
  label: string;
  callbackData: string;
}

// Исходящее сообщение бота (совместимо с OutgoingMessage из engine-core)
export type OutgoingMessageLike =
  | { kind: 'text'; text: string }
  | { kind: 'question'; text: string; buttons: OutgoingButtonLike[] }
  | { kind: 'system'; text: string; blockId?: string | null };

// Событие канала превью, доставляемое клиенту через OutboundQueue и Socket.IO
export type PreviewEvent =
  | { type: 'message'; message: OutgoingMessageLike }
  | { type: 'currentBlock'; blockId: string | null }
  | { type: 'variables'; variables: Record<string, string> }
  | { type: 'system'; text: string; blockId: string | null };

// Результат разбора chatId канала превью (`preview:<projectId>:<sessionId>`)
export interface ParsedPreviewChatId {
  projectId: string;
  sessionId: string;
}

// Разбирает chatId превью формата `preview:<projectId>:<sessionId>`.
// Разделение идёт по первому `:` после префикса: projectId не содержит двоеточий,
// а sessionId может содержать `:` (например, `preview:p:s:x` -> sessionId = `s:x`).
// При отсутствии префикса или пустых projectId/sessionId возвращает null.
export function parsePreviewChatId(chatId: string): ParsedPreviewChatId | null {
  if (!chatId.startsWith('preview:')) return null;
  const rest = chatId.slice('preview:'.length);
  const sep = rest.indexOf(':');
  if (sep <= 0 || sep === rest.length - 1) return null;
  return {
    projectId: rest.slice(0, sep),
    sessionId: rest.slice(sep + 1),
  };
}
