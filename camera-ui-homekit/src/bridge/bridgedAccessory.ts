import { Accessory, AccessoryEventTypes, Characteristic, Service } from '../hap.js';
import { generateValidAccessoryName, isBatteryInfo } from '../utils/utils.js';
import { addSensorService, sensorCategory } from './sensorAccessory.js';

import type { LoggerService, SensorDevice, SensorLike } from '@camera.ui/sdk';
import type { SensorServiceBinding } from './sensorAccessory.js';

export class BridgedAccessory {
  public readonly accessory: Accessory;

  private members = new Map<string, SensorLike>();
  private bindings: SensorServiceBinding[] = [];

  constructor(
    accessoryUUID: string,
    private anchorId: string | undefined,
    sensor: SensorLike,
    private logger: LoggerService,
  ) {
    this.accessory = new Accessory(accessoryName(sensor), accessoryUUID);
    this.accessory.on(AccessoryEventTypes.IDENTIFY, () => logger.debug(`${this.accessory.displayName} identified!`));
    this.set(sensor);
  }

  public get size(): number {
    return this.members.size;
  }

  public get batteryOnly(): boolean {
    return [...this.members.values()].every((sensor) => isBatteryInfo(sensor));
  }

  public set(sensor: SensorLike): void {
    this.members.set(sensor.id, sensor);
    this.render();
  }

  public delete(sensorId: string): void {
    if (this.members.delete(sensorId) && this.members.size) {
      this.render();
    }
  }

  public dispose(): void {
    for (const binding of this.bindings) {
      binding.dispose();
    }
    this.bindings = [];
    this.accessory.removeAllListeners();
  }

  private render(): void {
    for (const binding of this.bindings) {
      binding.dispose();
      this.accessory.removeService(binding.service);
    }

    const members = [...this.members.values()].sort((a, b) => Number(b.id === this.anchorId) - Number(a.id === this.anchorId));
    const main = members.find((sensor) => sensor.primary) ?? members.find((sensor) => !isBatteryInfo(sensor)) ?? members[0];
    const device = main.deviceInfo;
    const name = accessoryName(main);

    this.accessory.displayName = name;
    this.accessory.category = sensorCategory(main);
    this.applyInformation(name, main, device);

    let mainService: Service | undefined;
    this.bindings = members.flatMap((sensor) => {
      const serviceName = device ? generateValidAccessoryName(sensor.primary ? device.name : (sensor.shortName ?? sensor.displayName)) : name;
      const binding = addSensorService(this.accessory, sensor, serviceName, sensor.id === this.anchorId ? undefined : sensor.id, this.logger);
      if (!binding) {
        return [];
      }

      if (device) {
        binding.service.addOptionalCharacteristic(Characteristic.ConfiguredName);
        binding.service.setCharacteristic(Characteristic.ConfiguredName, serviceName);
      }
      if (device && sensor === main) {
        binding.service.setPrimaryService();
        mainService = binding.service;
      }
      return [binding];
    });

    const battery = this.bindings.find((binding) => binding.service.UUID === Service.Battery.UUID);
    if (mainService && battery) {
      mainService.addLinkedService(battery.service);
    }
  }

  private applyInformation(name: string, main: SensorLike, device: SensorDevice | undefined): void {
    const information = this.accessory.getService(Service.AccessoryInformation);
    information?.setCharacteristic(Characteristic.Name, name);
    information?.setCharacteristic(Characteristic.ConfiguredName, name);
    information?.setCharacteristic(Characteristic.Manufacturer, device?.manufacturer ?? 'camera.ui');
    information?.setCharacteristic(Characteristic.Model, device?.model ?? main.type);
    information?.setCharacteristic(Characteristic.SerialNumber, device ? (device.serialNumber ?? device.id) : main.id);

    const firmware = device?.firmware?.match(/\d+(?:\.\d+){0,2}/)?.[0];
    if (firmware) {
      information?.setCharacteristic(Characteristic.FirmwareRevision, firmware);
    }
  }
}

function accessoryName(sensor: SensorLike): string {
  return generateValidAccessoryName(sensor.deviceInfo?.name ?? (sensor.displayName || sensor.name));
}
