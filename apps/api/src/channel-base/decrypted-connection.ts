import type { BotStatus, MessengerType, VkBotConnectionConfig } from '@chatbot/model';

// Расшифрованные данные подключения бота к мессенджеру
export class DecryptedConnection {
  constructor(
    readonly botId: string,
    readonly messenger: MessengerType,
    readonly status: BotStatus,
    readonly token: string,
    readonly vk?: VkBotConnectionConfig,
  ) {}
}
