import type { DeviceInfo, SensorType } from '@camera.ui/sdk';
import type { HaDevice, HaRegistryEntry, Registry } from './types.js';

export interface EntityDevice {
  device: DeviceInfo;
  primary: boolean;
  shortName: string;
}

export function entityDevice(registry: Registry, entry: HaRegistryEntry | undefined, type: SensorType): EntityDevice | undefined {
  const device = entry?.device_id ? registry.devices.get(entry.device_id) : undefined;
  if (!entry || !device) return undefined;

  // an entity without a name of its own is the main feature of its device
  const ownName = (entry.name ?? entry.original_name)?.trim() ?? '';
  return { device: deviceInfo(device), primary: !ownName.length, shortName: ownName.length ? ownName : typeLabel(type) };
}

function deviceInfo(device: HaDevice): DeviceInfo {
  return {
    id: device.id,
    name: device.name_by_user ?? device.name ?? device.id,
    manufacturer: device.manufacturer ?? undefined,
    model: device.model ?? undefined,
    firmware: device.sw_version ?? undefined,
    serialNumber: device.serial_number ?? undefined,
  };
}

function typeLabel(type: SensorType): string {
  const words = type.replace(/([A-Z])/g, ' $1').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
