import { describe, expect, it, vi } from 'vitest';
import type { VkChannelAdapter } from './vk-channel.adapter';
import { VkWebhookController } from './vk-webhook.controller';

describe('VkWebhookController', () => {
  it('делегирует POST /webhook/vk/:botId в VkChannelAdapter.handleWebhook', async () => {
    const handleWebhook = vi.fn().mockResolvedValue('conf-xyz');
    const controller = new VkWebhookController({
      handleWebhook,
    } as unknown as VkChannelAdapter);

    const body = { type: 'confirmation', group_id: 42, secret: 's' };
    const result = await controller.receive('bot-42', body);

    expect(result).toBe('conf-xyz');
    expect(handleWebhook).toHaveBeenCalledWith('bot-42', body);
  });
});
