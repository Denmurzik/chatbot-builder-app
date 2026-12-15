import { UnauthorizedException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webhookSecret } from '../common/webhook-secret';
import type { TelegramChannelAdapter } from './telegram-channel.adapter';
import { TelegramWebhookController } from './telegram-webhook.controller';

describe('TelegramWebhookController', () => {
  const prevKey = process.env.VAULT_HASH_KEY;
  const key32 = Buffer.alloc(32, 9).toString('base64');

  beforeEach(() => {
    process.env.VAULT_HASH_KEY = key32;
  });

  afterEach(() => {
    if (prevKey === undefined) {
      delete process.env.VAULT_HASH_KEY;
    } else {
      process.env.VAULT_HASH_KEY = prevKey;
    }
  });

  function createController() {
    const adapter = {
      handleWebhook: vi.fn().mockResolvedValue(true),
    } as unknown as TelegramChannelAdapter;
    return { controller: new TelegramWebhookController(adapter), adapter };
  }

  it('возвращает 401 при отсутствии или несовпадении секрета без вызова адаптера', async () => {
    const { controller, adapter } = createController();
    await expect(controller.receive('bot-1', { update_id: 1 }, undefined)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(controller.receive('bot-1', { update_id: 1 }, 'wrong-secret')).rejects.toThrow(
      UnauthorizedException,
    );
    expect(adapter.handleWebhook).not.toHaveBeenCalled();
  });

  it('игнорирует тело без числового update_id и возвращает { ok: true }', async () => {
    const { controller, adapter } = createController();
    const secret = webhookSecret('bot-1');

    await expect(controller.receive('bot-1', null, secret)).resolves.toEqual({ ok: true });
    await expect(controller.receive('bot-1', { update_id: 'nope' }, secret)).resolves.toEqual({
      ok: true,
    });
    expect(adapter.handleWebhook).not.toHaveBeenCalled();
  });

  it('передаёт валидное обновление в adapter.handleWebhook при совпадении секрета', async () => {
    const { controller, adapter } = createController();
    const secret = webhookSecret('bot-1');
    const body = { update_id: 100, message: { message_id: 1, date: 0 } };

    await expect(controller.receive('bot-1', body, secret)).resolves.toEqual({ ok: true });
    expect(adapter.handleWebhook).toHaveBeenCalledWith('bot-1', body);
  });
});
