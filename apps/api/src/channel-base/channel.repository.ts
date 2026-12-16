import {
  parseVkStoredConfig,
  type BotStatus,
  type MessengerType,
  type VkBotConnectionConfig,
} from '@chatbot/model';
import { SecretVault, tokenAad } from '@chatbot/vault';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.module';
import { DecryptedConnection } from './decrypted-connection';

interface ConnectionRow {
  tokenCipher: string;
  tokenMask: string;
  config: unknown;
}

// Репозиторий базового слоя каналов: чтение и расшифровка подключений мессенджеров и операции с контекстами превью
@Injectable()
export class ChannelRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: SecretVault,
  ) {}

  // Возвращает все подключения указанного мессенджера для опубликованных ботов
  async findPublishedConnections(messenger: MessengerType): Promise<DecryptedConnection[]> {
    const rows = await this.prisma.client.messengerConnection.findMany({
      where: { messenger, bot: { status: 'PUBLISHED' } },
      select: {
        botId: true,
        tokenCipher: true,
        tokenMask: true,
        config: true,
        bot: { select: { status: true } },
      },
    });
    return rows.map((row) => this.decryptRow(row.botId, messenger, row.bot.status, row));
  }

  // Возвращает подключение бота вместе со статусом (включая CREATED — для VK Callback confirmation)
  async findConnection(
    botId: string,
    messenger: MessengerType,
  ): Promise<DecryptedConnection | null> {
    const row = await this.prisma.client.messengerConnection.findUnique({
      where: { botId_messenger: { botId, messenger } },
      select: {
        tokenCipher: true,
        tokenMask: true,
        config: true,
        bot: { select: { status: true } },
      },
    });
    if (!row) return null;
    return this.decryptRow(botId, messenger, row.bot.status, row);
  }

  // Возвращает подключение опубликованного Telegram-бота; при отсутствии строки подключения возвращает пустой токен
  async findPublishedTelegramBot(botId: string): Promise<DecryptedConnection | null> {
    const bot = await this.prisma.client.bot.findUnique({
      where: { id: botId },
      select: {
        status: true,
        connections: {
          where: { messenger: 'TELEGRAM' },
          select: { tokenCipher: true, tokenMask: true, config: true },
        },
      },
    });
    if (!bot || bot.status !== 'PUBLISHED') return null;
    const conn = bot.connections[0];
    if (!conn) {
      return new DecryptedConnection(botId, 'TELEGRAM', 'PUBLISHED', '');
    }
    return this.decryptRow(botId, 'TELEGRAM', bot.status, conn);
  }

  // Проверяет, принадлежит ли проект указанному автору
  async isProjectOwnedByAuthor(projectId: string, authorId: string): Promise<boolean> {
    const project = await this.prisma.client.project.findFirst({
      where: { id: projectId, authorId },
      select: { id: true },
    });
    return project !== null;
  }

  // Проверяет существование контекста диалога превью для пары chatId и userId
  async hasPreviewDialogContext(chatId: string, userId: string): Promise<boolean> {
    const existing = await this.prisma.client.dialogContext.findFirst({
      where: {
        botId: null,
        chatId,
        userId,
        channel: 'PREVIEW',
      },
      select: { id: true },
    });
    return existing !== null;
  }

  // Удаляет просроченные контексты превью (updatedAt < cutoff) вместе со связанными HTTP-запросами
  async pruneExpiredPreviewContexts(cutoff: Date): Promise<number> {
    return this.prisma.client.$transaction(async (tx) => {
      const expired = await tx.dialogContext.findMany({
        where: { channel: 'PREVIEW', updatedAt: { lt: cutoff } },
        select: { id: true },
      });
      if (expired.length === 0) return 0;

      const ids = expired.map((row) => row.id);
      await tx.dialogContext.updateMany({
        where: { id: { in: ids } },
        data: { currentRequestId: null },
      });
      await tx.httpRequest.deleteMany({
        where: { dialogContextId: { in: ids } },
      });
      const deleted = await tx.dialogContext.deleteMany({
        where: { id: { in: ids } },
      });
      return deleted.count;
    });
  }

  private decryptRow(
    botId: string,
    messenger: MessengerType,
    status: BotStatus,
    row: ConnectionRow,
  ): DecryptedConnection {
    const token = this.vault.decrypt(
      { cipherText: row.tokenCipher, mask: row.tokenMask },
      tokenAad(botId, messenger === 'VK' ? 'VK' : undefined),
    );
    if (messenger !== 'VK') {
      return new DecryptedConnection(botId, messenger, status, token);
    }
    const stored = parseVkStoredConfig(row.config);
    if (!stored) {
      return new DecryptedConnection(botId, 'VK', status, token);
    }
    const secret = stored.secretCipher
      ? this.vault.decrypt(
          { cipherText: stored.secretCipher, mask: stored.secretMask ?? '' },
          tokenAad(botId, 'VK_SECRET'),
        )
      : undefined;
    const vk: VkBotConnectionConfig = {
      groupId: stored.groupId,
      mode: stored.mode,
      ...(stored.confirmationCode ? { confirmationCode: stored.confirmationCode } : {}),
      ...(secret ? { secret } : {}),
    };
    return new DecryptedConnection(botId, 'VK', status, token, vk);
  }
}
