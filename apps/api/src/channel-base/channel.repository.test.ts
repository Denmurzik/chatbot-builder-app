import { SecretVault, tokenAad } from '@chatbot/vault';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../prisma/prisma.module';
import { ChannelRepository } from './channel.repository';
import { DecryptedConnection } from './decrypted-connection';

const TEST_MASTER_KEY = Buffer.alloc(32, 7);
const TEST_HASH_KEY = Buffer.alloc(32, 9);

function createVault(): SecretVault {
  return new SecretVault(TEST_MASTER_KEY, TEST_HASH_KEY);
}

function createPrismaMock() {
  const tx = {
    dialogContext: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    httpRequest: {
      deleteMany: vi.fn(),
    },
  };
  const client = {
    messengerConnection: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    bot: {
      findUnique: vi.fn(),
    },
    project: {
      findFirst: vi.fn(),
    },
    dialogContext: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  };
  return { prisma: { client } as unknown as PrismaService, client, tx };
}

describe('ChannelRepository', () => {
  it('findPublishedConnections расшифровывает Telegram-токен с AAD tokenAad(botId)', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const enc = vault.encrypt('123456:TG-TOKEN', tokenAad('bot-tg-1'));

    client.messengerConnection.findMany.mockResolvedValue([
      {
        botId: 'bot-tg-1',
        tokenCipher: enc.cipherText,
        tokenMask: enc.mask,
        config: null,
        bot: { status: 'PUBLISHED' },
      },
    ]);

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findPublishedConnections('TELEGRAM');

    expect(client.messengerConnection.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { messenger: 'TELEGRAM', bot: { status: 'PUBLISHED' } },
      }),
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toBeInstanceOf(DecryptedConnection);
    expect(result[0]).toEqual(
      new DecryptedConnection('bot-tg-1', 'TELEGRAM', 'PUBLISHED', '123456:TG-TOKEN'),
    );
  });

  it('findPublishedConnections расшифровывает VK-токен (VK) и секрет (VK_SECRET)', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const encToken = vault.encrypt('vk1.a.TOKEN', tokenAad('bot-vk-1', 'VK'));
    const encSecret = vault.encrypt('vk-secret-key', tokenAad('bot-vk-1', 'VK_SECRET'));

    client.messengerConnection.findMany.mockResolvedValue([
      {
        botId: 'bot-vk-1',
        tokenCipher: encToken.cipherText,
        tokenMask: encToken.mask,
        config: {
          groupId: 12345,
          mode: 'LONG_POLL',
          confirmationCode: 'confirm-abc',
          secretCipher: encSecret.cipherText,
          secretMask: encSecret.mask,
        },
        bot: { status: 'PUBLISHED' },
      },
    ]);

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findPublishedConnections('VK');

    expect(result).toEqual([
      new DecryptedConnection('bot-vk-1', 'VK', 'PUBLISHED', 'vk1.a.TOKEN', {
        groupId: 12345,
        mode: 'LONG_POLL',
        confirmationCode: 'confirm-abc',
        secret: 'vk-secret-key',
      }),
    ]);
  });

  it('findConnection возвращает подключение VK даже для CREATED-бота (для confirmation)', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const encToken = vault.encrypt('vk1.a.CREATED', tokenAad('bot-vk-2', 'VK'));

    client.messengerConnection.findUnique.mockResolvedValue({
      tokenCipher: encToken.cipherText,
      tokenMask: encToken.mask,
      config: {
        groupId: 999,
        mode: 'CALLBACK',
        confirmationCode: 'code-999',
      },
      bot: { status: 'CREATED' },
    });

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findConnection('bot-vk-2', 'VK');

    expect(client.messengerConnection.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { botId_messenger: { botId: 'bot-vk-2', messenger: 'VK' } },
      }),
    );
    expect(result).toEqual(
      new DecryptedConnection('bot-vk-2', 'VK', 'CREATED', 'vk1.a.CREATED', {
        groupId: 999,
        mode: 'CALLBACK',
        confirmationCode: 'code-999',
      }),
    );
  });

  it('findConnection возвращает null, если подключение не найдено', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    client.messengerConnection.findUnique.mockResolvedValue(null);

    const repo = new ChannelRepository(prisma, vault);
    expect(await repo.findConnection('missing', 'TELEGRAM')).toBeNull();
  });

  it('findConnection оставляет vk = undefined при некорректной конфигурации VK', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const encToken = vault.encrypt('vk1.a.BADCFG', tokenAad('bot-vk-3', 'VK'));

    client.messengerConnection.findUnique.mockResolvedValue({
      tokenCipher: encToken.cipherText,
      tokenMask: encToken.mask,
      config: { groupId: -1 },
      bot: { status: 'PUBLISHED' },
    });

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findConnection('bot-vk-3', 'VK');

    expect(result).toEqual(
      new DecryptedConnection('bot-vk-3', 'VK', 'PUBLISHED', 'vk1.a.BADCFG'),
    );
    expect(result?.vk).toBeUndefined();
  });

  it('findPublishedTelegramBot возвращает пустой токен, если у опубликованного бота нет строки подключения', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();

    client.bot.findUnique.mockResolvedValue({
      status: 'PUBLISHED',
      connections: [],
    });

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findPublishedTelegramBot('bot-no-conn');

    expect(result).toEqual(
      new DecryptedConnection('bot-no-conn', 'TELEGRAM', 'PUBLISHED', ''),
    );
  });

  it('findPublishedTelegramBot возвращает расшифрованный токен для опубликованного бота с подключением', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const enc = vault.encrypt('999:REAL-TG', tokenAad('bot-tg-2'));

    client.bot.findUnique.mockResolvedValue({
      status: 'PUBLISHED',
      connections: [{ tokenCipher: enc.cipherText, tokenMask: enc.mask, config: null }],
    });

    const repo = new ChannelRepository(prisma, vault);
    const result = await repo.findPublishedTelegramBot('bot-tg-2');

    expect(result).toEqual(
      new DecryptedConnection('bot-tg-2', 'TELEGRAM', 'PUBLISHED', '999:REAL-TG'),
    );
  });

  it('findPublishedTelegramBot возвращает null для отсутствующего или неопубликованного бота', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const repo = new ChannelRepository(prisma, vault);

    client.bot.findUnique.mockResolvedValueOnce(null);
    expect(await repo.findPublishedTelegramBot('missing')).toBeNull();

    client.bot.findUnique.mockResolvedValueOnce({ status: 'CREATED', connections: [] });
    expect(await repo.findPublishedTelegramBot('draft')).toBeNull();
  });

  it('isProjectOwnedByAuthor проверяет принадлежность проекта автору', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const repo = new ChannelRepository(prisma, vault);

    client.project.findFirst.mockResolvedValueOnce({ id: 'proj-1' });
    expect(await repo.isProjectOwnedByAuthor('proj-1', 'author-1')).toBe(true);
    expect(client.project.findFirst).toHaveBeenCalledWith({
      where: { id: 'proj-1', authorId: 'author-1' },
      select: { id: true },
    });

    client.project.findFirst.mockResolvedValueOnce(null);
    expect(await repo.isProjectOwnedByAuthor('proj-1', 'author-2')).toBe(false);
  });

  it('hasPreviewDialogContext проверяет наличие контекста превью для chatId и userId', async () => {
    const vault = createVault();
    const { prisma, client } = createPrismaMock();
    const repo = new ChannelRepository(prisma, vault);

    client.dialogContext.findFirst.mockResolvedValueOnce({ id: 'ctx-1' });
    expect(await repo.hasPreviewDialogContext('preview:p1:s1', 'author:a1')).toBe(true);
    expect(client.dialogContext.findFirst).toHaveBeenCalledWith({
      where: {
        botId: null,
        chatId: 'preview:p1:s1',
        userId: 'author:a1',
        channel: 'PREVIEW',
      },
      select: { id: true },
    });

    client.dialogContext.findFirst.mockResolvedValueOnce(null);
    expect(await repo.hasPreviewDialogContext('preview:p1:s2', 'author:a1')).toBe(false);
  });

  it('pruneExpiredPreviewContexts возвращает 0, если просроченных контекстов нет', async () => {
    const vault = createVault();
    const { prisma, tx } = createPrismaMock();
    tx.dialogContext.findMany.mockResolvedValue([]);

    const repo = new ChannelRepository(prisma, vault);
    const cutoff = new Date('2026-01-01T00:00:00Z');
    const removed = await repo.pruneExpiredPreviewContexts(cutoff);

    expect(removed).toBe(0);
    expect(tx.dialogContext.findMany).toHaveBeenCalledWith({
      where: { channel: 'PREVIEW', updatedAt: { lt: cutoff } },
      select: { id: true },
    });
    expect(tx.dialogContext.updateMany).not.toHaveBeenCalled();
    expect(tx.httpRequest.deleteMany).not.toHaveBeenCalled();
    expect(tx.dialogContext.deleteMany).not.toHaveBeenCalled();
  });

  it('pruneExpiredPreviewContexts обнуляет currentRequestId и удаляет HTTP-запросы и контексты', async () => {
    const vault = createVault();
    const { prisma, tx } = createPrismaMock();
    tx.dialogContext.findMany.mockResolvedValue([{ id: 'ctx-1' }, { id: 'ctx-2' }]);
    tx.dialogContext.deleteMany.mockResolvedValue({ count: 2 });

    const repo = new ChannelRepository(prisma, vault);
    const cutoff = new Date('2026-01-01T00:00:00Z');
    const removed = await repo.pruneExpiredPreviewContexts(cutoff);

    expect(removed).toBe(2);
    expect(tx.dialogContext.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ctx-1', 'ctx-2'] } },
      data: { currentRequestId: null },
    });
    expect(tx.httpRequest.deleteMany).toHaveBeenCalledWith({
      where: { dialogContextId: { in: ['ctx-1', 'ctx-2'] } },
    });
    expect(tx.dialogContext.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['ctx-1', 'ctx-2'] } },
    });
  });
});
