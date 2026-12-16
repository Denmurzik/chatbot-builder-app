import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiConfig } from '../config';
import { VkApiClient } from './vk-api.client';

function makeApiConfig(): ApiConfig {
  return {
    databaseUrl: 'postgresql://localhost/test',
    jwtSecret: 'secret',
    port: 3000,
    nodeEnv: 'test',
    isProduction: false,
    telegramPolling: false,
    vkApiBaseUrl: 'http://127.0.0.1:9999/method',
    vkPollingEnabled: true,
  };
}

describe('VkApiClient.sendMessage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('вызывает messages.send с peer_id, random_id, message и сериализованной keyboard', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ response: 12345 }), { status: 200 }),
    );
    const client = new VkApiClient(makeApiConfig());

    const msgId = await client.sendMessage('vk-tok', {
      peerId: 2000001,
      message: 'Выберите',
      keyboard: {
        inline: true,
        buttons: [
          [{ action: { type: 'callback', label: 'Да', payload: '{"callbackData":"q:0"}' } }],
        ],
      },
    });

    expect(msgId).toBe(12345);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:9999/method/messages.send');
    const body = new URLSearchParams(String(init?.body));
    expect(body.get('peer_id')).toBe('2000001');
    expect(body.get('message')).toBe('Выберите');
    expect(body.get('access_token')).toBe('vk-tok');
    expect(body.get('v')).toBe('5.199');
    expect(Number(body.get('random_id'))).toBeGreaterThanOrEqual(1);
    expect(JSON.parse(body.get('keyboard') ?? '{}')).toEqual({
      inline: true,
      buttons: [
        [{ action: { type: 'callback', label: 'Да', payload: '{"callbackData":"q:0"}' } }],
      ],
    });
  });
});
