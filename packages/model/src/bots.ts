import { z } from 'zod';
import { envVarViewSchema } from './environment';

// Статус бота, тип мессенджера и представление бота для клиента (без токенов и секретов)
export const botStatusSchema = z.enum(['CREATED', 'PUBLISHED']);
export type BotStatus = z.infer<typeof botStatusSchema>;

export const messengerTypeSchema = z.enum(['TELEGRAM', 'VK']);
export type MessengerType = z.infer<typeof messengerTypeSchema>;

export const vkConnectionModeSchema = z.enum(['CALLBACK', 'LONG_POLL']);
export type VkConnectionMode = z.infer<typeof vkConnectionModeSchema>;

// Метаданные подключения VK, хранимые в MessengerConnection.config
export interface VkStoredConfig {
  groupId: number;
  mode: VkConnectionMode;
  confirmationCode?: string;
  secretCipher?: string;
  secretMask?: string;
}

// Разбирает JSON-конфигурацию подключения VK из БД
export function parseVkStoredConfig(raw: unknown): VkStoredConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.groupId !== 'number' || !Number.isInteger(obj.groupId) || obj.groupId <= 0) {
    return null;
  }
  const mode: VkConnectionMode = obj.mode === 'LONG_POLL' ? 'LONG_POLL' : 'CALLBACK';
  return {
    groupId: obj.groupId,
    mode,
    ...(typeof obj.confirmationCode === 'string' && obj.confirmationCode.length > 0
      ? { confirmationCode: obj.confirmationCode }
      : {}),
    ...(typeof obj.secretCipher === 'string' && obj.secretCipher.length > 0
      ? { secretCipher: obj.secretCipher }
      : {}),
    ...(typeof obj.secretMask === 'string' && obj.secretMask.length > 0
      ? { secretMask: obj.secretMask }
      : {}),
  };
}

// Конфигурация подключения VK для рантайм-обработчика (секрет уже расшифрован оркестратором)
export interface VkBotConnectionConfig {
  groupId: number;
  mode: VkConnectionMode;
  confirmationCode?: string;
  secret?: string;
}

// Расшифрованная конфигурация экземпляра рантайм-обработчика бота (передаётся в конструктор)
export interface MessengerBotRuntimeConfig {
  botId: string;
  messenger: MessengerType;
  token: string;
  vk?: VkBotConnectionConfig;
}

export const botConnectionViewSchema = z.object({
  messenger: messengerTypeSchema,
  tokenMask: z.string(),
  vkGroupId: z.number().int().positive().optional(),
  vkMode: vkConnectionModeSchema.optional(),
  vkHasSecret: z.boolean().optional(),
  vkConfirmationCode: z.string().optional(),
});
export type BotConnectionView = z.infer<typeof botConnectionViewSchema>;

export const botViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: botStatusSchema,
  publishedAt: z.string().nullable(),
  connections: z.array(botConnectionViewSchema),
  environment: z.array(envVarViewSchema),
});

export type BotView = z.infer<typeof botViewSchema>;
