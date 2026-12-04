import { DoorbellProperty, LightCapability, LightProperty, SirenProperty } from '@camera.ui/sdk';

import { Characteristic, Service } from '../hap.js';
import { bindBatteryCharacteristics } from '../utils/battery.js';
import { followReachability, isBatteryInfo, isDoorbellTrigger, isLightControl, isSensorInUse, isSirenControl, Subscribed, writeSensor } from '../utils/utils.js';

import type { BatteryInfoLike, CameraDevice, DetectionEvent, DetectionEventType, Disposable, LightControlLike, SensorLike, SirenControlLike } from '@camera.ui/sdk';
import type { Accessory, CharacteristicValue } from '../hap.js';
import type { ServiceNameStore } from '../utils/serviceNames.js';

export class CameraServices extends Subscribed {
  public services: Service[] = [];
  public motionService: Service;

  private accessory: Accessory;
  private cameraDevice: CameraDevice;
  private cameraLogger: CameraDevice['logger'];

  private doorbellService?: Service;
  private batteryService?: Service;

  private offeredSensors = new Map<string, SensorLike>();
  private sensorSubscriptions = new Map<string, Disposable>();
  private capabilitySubscriptions = new Map<string, Disposable>();
  private reachabilitySubscriptions = new Map<string, Disposable>();
  private sensorServices = new Map<string, Service>();
  private doorbellSensorIds = new Set<string>();
  private ringingSensorIds = new Set<string>();
  private batterySensorId?: string;

  private activeEventTypes?: Set<string>;

  constructor(
    accessory: Accessory,
    cameraDevice: CameraDevice,
    sensors: Iterable<SensorLike>,
    private names: ServiceNameStore,
  ) {
    super();

    this.accessory = accessory;
    this.cameraDevice = cameraDevice;
    this.cameraLogger = cameraDevice.logger;

    this.cameraLogger.debug('Adding services');

    this.motionService = this.addMotionService();

    if (this.cameraDevice.type === 'doorbell') {
      this.ensureDoorbellService();
    }

    this.addSubscriptions(
      this.cameraDevice.onDetectionEvent.subscribe(({ type, event }) => this.handleDetectionEvent(type, event)),

      this.cameraDevice.onPropertyChange('type').subscribe(({ newData }) => {
        if (newData === 'doorbell') {
          this.ensureDoorbellService();
        } else if (!this.doorbellSensorIds.size) {
          this.removeDoorbellService();
        }
      }),

      this.cameraDevice.onPropertyChange('assignments').subscribe(() => this.followSensorUse()),
    );

    for (const sensor of sensors) {
      this.addSensor(sensor);
    }
  }

  public get eventActive(): boolean {
    return this.activeEventTypes !== undefined || this.ringingSensorIds.size > 0;
  }

  public addSensor(sensor: SensorLike): void {
    this.offeredSensors.set(sensor.id, sensor);
    if (isSensorInUse(this.cameraDevice, sensor)) {
      this.addSensorServices(sensor);
    }
  }

  public removeSensor(sensorId: string): void {
    this.offeredSensors.delete(sensorId);
    this.removeSensorServices(sensorId);
  }

  public cleanup(): void {
    for (const sub of this.sensorSubscriptions.values()) {
      sub.dispose();
    }
    this.sensorSubscriptions.clear();

    for (const sub of this.capabilitySubscriptions.values()) {
      sub.dispose();
    }
    this.capabilitySubscriptions.clear();

    for (const sub of this.reachabilitySubscriptions.values()) {
      sub.dispose();
    }
    this.reachabilitySubscriptions.clear();

    this.doorbellSensorIds.clear();
    this.ringingSensorIds.clear();
    this.sensorServices.clear();
    this.unsubscribe();
    this.services.forEach((service) => service.removeAllListeners());
  }

  private followSensorUse(): void {
    for (const sensor of this.offeredSensors.values()) {
      if (isSensorInUse(this.cameraDevice, sensor)) {
        this.addSensorServices(sensor);
      } else {
        this.removeSensorServices(sensor.id);
      }
    }
  }

  private addSensorServices(sensor: SensorLike): void {
    if (this.sensorSubscriptions.has(sensor.id)) {
      return;
    }

    if (isBatteryInfo(sensor)) {
      this.addBatteryService(sensor);
    } else if (isDoorbellTrigger(sensor)) {
      this.addDoorbellSensor(sensor);
    } else if (isLightControl(sensor)) {
      this.addLightService(sensor);
    } else if (isSirenControl(sensor)) {
      this.addSirenService(sensor);
    }
  }

  private removeSensorServices(sensorId: string): void {
    this.sensorSubscriptions.get(sensorId)?.dispose();
    this.sensorSubscriptions.delete(sensorId);
    this.capabilitySubscriptions.get(sensorId)?.dispose();
    this.capabilitySubscriptions.delete(sensorId);
    this.reachabilitySubscriptions.get(sensorId)?.dispose();
    this.reachabilitySubscriptions.delete(sensorId);

    this.ringingSensorIds.delete(sensorId);
    if (this.doorbellSensorIds.delete(sensorId) && !this.doorbellSensorIds.size && this.cameraDevice.type !== 'doorbell') {
      this.removeDoorbellService();
    }

    const sensorService = this.sensorServices.get(sensorId);
    if (sensorService) {
      this.cameraLogger.debug(`Removing service for sensor: ${sensorId}`);
      this.accessory.removeService(sensorService);
      this.sensorServices.delete(sensorId);

      const serviceIdx = this.services.indexOf(sensorService);
      if (serviceIdx > -1) {
        this.services.splice(serviceIdx, 1);
      }
    }

    if (this.batterySensorId === sensorId && this.batteryService) {
      this.cameraLogger.debug('Removing battery service');
      this.accessory.removeService(this.batteryService);

      const idx = this.services.indexOf(this.batteryService);
      if (idx > -1) {
        this.services.splice(idx, 1);
      }
      this.batteryService = undefined;
      this.batterySensorId = undefined;
    }
  }

  private handleDetectionEvent(type: DetectionEventType, event: DetectionEvent): void {
    if (type === 'end') {
      if (this.activeEventTypes?.has('motion')) {
        this.motionService.getCharacteristic(Characteristic.MotionDetected).updateValue(false);
      }
      this.activeEventTypes = undefined;
      return;
    }

    const seen = (this.activeEventTypes ??= new Set());

    if (!seen.has('motion') && event.types.includes('motion')) {
      seen.add('motion');
      this.motionService.getCharacteristic(Characteristic.MotionDetected).updateValue(true);
    }
  }

  private addMotionService(): Service {
    this.cameraLogger.debug('Adding motion service');

    const motionService = this.accessory.getService(Service.MotionSensor) ?? this.accessory.addService(Service.MotionSensor, 'Motion Sensor');
    this.names.keep(motionService);

    motionService.getCharacteristic(Characteristic.MotionDetected).updateValue(false);
    motionService.getCharacteristic(Characteristic.MotionDetected).on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        this.cameraLogger.debug('Motion sensor state changed to', change.newValue);
      }
    });

    this.services.push(motionService);
    return motionService;
  }

  private ensureDoorbellService(): Service {
    if (this.doorbellService) {
      return this.doorbellService;
    }

    this.cameraLogger.debug('Adding doorbell service');

    const doorbellService = this.accessory.getService(Service.Doorbell) ?? this.accessory.addService(Service.Doorbell, 'Doorbell');
    this.names.keep(doorbellService);

    doorbellService.getCharacteristic(Characteristic.ProgrammableSwitchEvent).on('change', (change) => {
      if (change.oldValue !== change.newValue) {
        this.cameraLogger.debug('Doorbell triggered');
      }
    });

    this.doorbellService = doorbellService;
    this.services.push(doorbellService);
    return doorbellService;
  }

  private removeDoorbellService(): void {
    if (!this.doorbellService) {
      return;
    }

    this.cameraLogger.debug('Removing doorbell service');
    this.accessory.removeService(this.doorbellService);

    const idx = this.services.indexOf(this.doorbellService);
    if (idx > -1) {
      this.services.splice(idx, 1);
    }
    this.doorbellService = undefined;
  }

  private addDoorbellSensor(sensor: SensorLike): void {
    const doorbellService = this.ensureDoorbellService();
    this.doorbellSensorIds.add(sensor.id);
    const ringProperty: string = DoorbellProperty.Ring;

    const sub = sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property !== ringProperty) {
        return;
      }
      if (value !== true) {
        this.ringingSensorIds.delete(sensor.id);
        return;
      }

      this.ringingSensorIds.add(sensor.id);
      this.cameraLogger.debug(`Doorbell ring from sensor: ${sensor.displayName}`);
      doorbellService.getCharacteristic(Characteristic.ProgrammableSwitchEvent).updateValue(Characteristic.ProgrammableSwitchEvent.SINGLE_PRESS);
    });

    this.sensorSubscriptions.set(sensor.id, sub);
  }

  private addLightService(sensor: LightControlLike): void {
    const sensorId = sensor.id;
    const displayName = sensor.displayName || sensor.name;
    const subtype = sensorId;

    let lightService = this.accessory.getServiceById(Service.Lightbulb, subtype);

    const addBrightnessCharacteristic = (service: Service): void => {
      if (!service.testCharacteristic(Characteristic.Brightness)) {
        this.cameraLogger.debug(`Adding brightness characteristic to light: ${displayName}`);
        service.addCharacteristic(Characteristic.Brightness);

        service
          .getCharacteristic(Characteristic.Brightness)
          .onSet(async (value: CharacteristicValue) => {
            await writeSensor(this.cameraLogger, sensor, LightProperty.Brightness, value);
          })
          .on('change', (change) => {
            if (change.oldValue !== change.newValue) {
              this.cameraLogger.debug(`Light ${displayName} brightness changed to`, change.newValue);
            }
          });

        const brightness = sensor.getValue(LightProperty.Brightness) ?? 100;
        service.getCharacteristic(Characteristic.Brightness).updateValue(brightness as CharacteristicValue);
      }
    };

    if (!lightService) {
      const hasBrightness = sensor.hasCapability(LightCapability.Brightness);
      this.cameraLogger.debug(`Adding light service: ${displayName}, hasBrightness: ${hasBrightness}`);

      lightService = this.accessory.addService(Service.Lightbulb, displayName, subtype);
      this.names.keep(lightService);

      lightService
        .getCharacteristic(Characteristic.On)
        .onSet(async (value: CharacteristicValue) => {
          await writeSensor(this.cameraLogger, sensor, LightProperty.On, value);
        })
        .on('change', (change) => {
          if (change.oldValue !== change.newValue) {
            this.cameraLogger.debug(`Light ${displayName} changed to`, change.newValue);
          }
        });

      if (hasBrightness) {
        addBrightnessCharacteristic(lightService);
      }

      this.services.push(lightService);
      this.sensorServices.set(sensorId, lightService);
    }

    const on = sensor.getValue(LightProperty.On) ?? false;
    lightService.getCharacteristic(Characteristic.On).updateValue(on as CharacteristicValue);

    if (sensor.hasCapability(LightCapability.Brightness)) {
      const brightness = sensor.getValue(LightProperty.Brightness) ?? 100;
      lightService.getCharacteristic(Characteristic.Brightness).updateValue(brightness as CharacteristicValue);
    }

    const sub = sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === LightProperty.On) {
        lightService.getCharacteristic(Characteristic.On).updateValue(value as CharacteristicValue);
      } else if (property === LightProperty.Brightness && sensor.hasCapability(LightCapability.Brightness)) {
        lightService.getCharacteristic(Characteristic.Brightness).updateValue(value as CharacteristicValue);
      }
    });
    this.sensorSubscriptions.set(sensorId, sub);

    const capSub = sensor.onCapabilitiesChanged.subscribe((capabilities) => {
      if (capabilities.includes(LightCapability.Brightness)) {
        addBrightnessCharacteristic(lightService);
      }
    });
    this.capabilitySubscriptions.set(sensorId, capSub);
    this.reachabilitySubscriptions.set(
      sensorId,
      followReachability(sensor, () => [lightService]),
    );
  }

  private addSirenService(sensor: SirenControlLike): void {
    const sensorId = sensor.id;
    const displayName = sensor.displayName || sensor.name;
    const subtype = sensorId;

    let sirenService = this.accessory.getServiceById(Service.Switch, subtype);

    if (!sirenService) {
      this.cameraLogger.debug(`Adding siren service: ${displayName}`);

      sirenService = this.accessory.addService(Service.Switch, displayName, subtype);
      this.names.keep(sirenService);

      sirenService
        .getCharacteristic(Characteristic.On)
        .onSet(async (value: CharacteristicValue) => {
          await writeSensor(this.cameraLogger, sensor, SirenProperty.Active, value);
        })
        .on('change', (change) => {
          if (change.oldValue !== change.newValue) {
            this.cameraLogger.debug(`Siren ${displayName} changed to`, change.newValue);
          }
        });

      this.services.push(sirenService);
      this.sensorServices.set(sensorId, sirenService);
    }

    const active = sensor.getValue(SirenProperty.Active) ?? false;
    sirenService.getCharacteristic(Characteristic.On).updateValue(active as CharacteristicValue);

    const sub = sensor.onPropertyChanged.subscribe(({ property, value }) => {
      if (property === SirenProperty.Active) {
        sirenService.getCharacteristic(Characteristic.On).updateValue(value as CharacteristicValue);
      }
    });
    this.sensorSubscriptions.set(sensorId, sub);
    this.reachabilitySubscriptions.set(
      sensorId,
      followReachability(sensor, () => [sirenService]),
    );
  }

  private addBatteryService(sensor: BatteryInfoLike): void {
    this.batterySensorId = sensor.id;
    const batteryService = this.batteryService ?? this.accessory.getService(Service.Battery) ?? this.accessory.addService(Service.Battery, 'Battery');
    if (!this.services.includes(batteryService)) {
      this.names.keep(batteryService);
      this.services.push(batteryService);
    }
    this.batteryService = batteryService;
    this.sensorSubscriptions.set(sensor.id, bindBatteryCharacteristics(batteryService, sensor, this.cameraLogger));
  }
}
