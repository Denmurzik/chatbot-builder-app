import { Body, Controller, Header, HttpCode, Param, Post } from '@nestjs/common';
import { VkChannelAdapter, type VkCallbackBody } from './vk-channel.adapter';

// Публичный контроллер VK Callback API
@Controller('webhook/vk')
export class VkWebhookController {
  constructor(private readonly adapter: VkChannelAdapter) {}

  @Post(':botId')
  @HttpCode(200)
  @Header('Content-Type', 'text/plain; charset=utf-8')
  receive(@Param('botId') botId: string, @Body() body: VkCallbackBody): Promise<string> {
    return this.adapter.handleWebhook(botId, body);
  }
}
