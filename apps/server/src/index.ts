import { WORLD_PROTOCOL_VERSION } from '@world/shared';

export function getServerBanner(): string {
  return `World Server (protocol ${WORLD_PROTOCOL_VERSION})`;
}
