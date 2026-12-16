import { Module } from '@nestjs/common';
import { ChannelRepository } from './channel.repository';

// Общий базовый модуль каналов взаимодействия
@Module({
  providers: [ChannelRepository],
  exports: [ChannelRepository],
})
export class ChannelBaseModule {}
