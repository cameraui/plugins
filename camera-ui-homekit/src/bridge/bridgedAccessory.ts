import { Accessory, AccessoryEventTypes, Categories, Characteristic, Service } from '../hap.js';
import { generateValidAccessoryName, isBatteryInfo, isValveControl } from '../utils/utils.js';
import { addSensorServices, bindIrrigationSystem, displayUnits, isIrrigation, sensorCategory } from './sensorAccessory.js';

import type { LoggerService, SensorLike, UnitSystem } from '@camera.ui/sdk';
import type { IrrigationZone, SensorServiceBinding, ZoneSettings } from './sensorAccessory.js';

export class BridgedAccessory {
  public readonly accessory: Accessory;

  private members = new Map<string, SensorLike>();
  private bindings: SensorServiceBinding[] = [];

  constructor(
    accessoryUUID: string,
    private anchorId: string | undefined,
    sensor: SensorLike,
    private logger: LoggerService,
    private unitSystem: UnitSystem,
    private zoneSettings: ZoneSettings,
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

  public setUnitSystem(unitSystem: UnitSystem): void {
    this.unitSystem = unitSystem;
    for (const service of this.accessory.services) {
      if (service.testCharacteristic(Characteristic.TemperatureDisplayUnits)) {
        service.updateCharacteristic(Characteristic.TemperatureDisplayUnits, displayUnits(unitSystem));
      }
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
      binding.services.forEach((service) => this.accessory.removeService(service));
    }

    const members = [...this.members.values()].sort((a, b) => Number(b.id === this.anchorId) - Number(a.id === this.anchorId));
    const main = members.find((sensor) => sensor.primary) ?? members.find((sensor) => !isBatteryInfo(sensor)) ?? members[0];
    const device = main.deviceInfo;
    const name = accessoryName(main);

    this.accessory.displayName = name;
    applyInformation(this.accessory, name, main);

    let mainService: Service | undefined;
    const zones: IrrigationZone[] = [];
    this.bindings = members.flatMap((sensor) => {
      const serviceName = device ? generateValidAccessoryName(sensor.primary ? device.name : (sensor.shortName ?? sensor.displayName)) : name;
      const subtype = sensor.id === this.anchorId ? undefined : sensor.id;
      const binding = addSensorServices(this.accessory, sensor, serviceName, subtype, this.logger, () => this.render(), this.unitSystem);
      if (!binding) {
        return [];
      }

      for (const service of device ? binding.services : []) {
        service.addOptionalCharacteristic(Characteristic.ConfiguredName);
        service.setCharacteristic(Characteristic.ConfiguredName, service.displayName);
      }
      if (device && isValveControl(sensor) && isIrrigation(sensor)) {
        zones.push({ valve: sensor, service: binding.services[0] });
      }
      if (device && sensor === main && binding.services.length) {
        mainService = binding.services[0];
      }
      return [binding];
    });

    if (zones.length) {
      const system = bindIrrigationSystem(this.accessory, zones, name, this.zoneSettings, this.logger);
      this.bindings.push(system);
      mainService = system.services[0];
    }
    this.accessory.category = zones.length ? Categories.SPRINKLER : sensorCategory(main);
    mainService?.setPrimaryService();

    const services = this.bindings.flatMap((binding) => binding.services);
    const battery = services.find((service) => service.UUID === Service.Battery.UUID);
    if (mainService && battery) {
      mainService.addLinkedService(battery);
    }
    this.labelServices(services);
  }

  private labelServices(services: Service[]): void {
    // Home orders several buttons or valves of one accessory by their label index
    const indexed = services.some((service) => service.testCharacteristic(Characteristic.ServiceLabelIndex));
    const label = this.accessory.getService(Service.ServiceLabel);
    if (indexed && !label) {
      this.accessory.addService(Service.ServiceLabel).setCharacteristic(Characteristic.ServiceLabelNamespace, Characteristic.ServiceLabelNamespace.ARABIC_NUMERALS);
    } else if (!indexed && label) {
      this.accessory.removeService(label);
    }
  }
}

export function accessoryName(sensor: SensorLike): string {
  return generateValidAccessoryName(sensor.deviceInfo?.name ?? (sensor.displayName || sensor.name));
}

export function applyInformation(accessory: Accessory, name: string, sensor: SensorLike): void {
  const device = sensor.deviceInfo;
  const information = accessory.getService(Service.AccessoryInformation);
  information?.setCharacteristic(Characteristic.Name, name);
  information?.setCharacteristic(Characteristic.ConfiguredName, name);
  information?.setCharacteristic(Characteristic.Manufacturer, device?.manufacturer ?? 'camera.ui');
  information?.setCharacteristic(Characteristic.Model, device?.model ?? sensor.type);
  information?.setCharacteristic(Characteristic.SerialNumber, device ? (device.serialNumber ?? device.id) : sensor.id);

  const firmware = device?.firmware?.match(/\d+(?:\.\d+){0,2}/)?.[0];
  if (firmware) {
    information?.setCharacteristic(Characteristic.FirmwareRevision, firmware);
  }
}
