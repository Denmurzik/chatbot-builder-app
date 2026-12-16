// Токены внедрения зависимостей и конфигурация приложения engine
export const APP_CONFIG = Symbol('APP_CONFIG');
export const PRISMA = Symbol('PRISMA');
export const EVENT_QUEUE = Symbol('EVENT_QUEUE');
export const OUTBOUND_QUEUE = Symbol('OUTBOUND_QUEUE');

export interface AppConfig {
  databaseUrl: string;
  redisUrl: string;
  // Префикс ключей BullMQ (в тестах — уникальный)
  queuePrefix?: string;
}
