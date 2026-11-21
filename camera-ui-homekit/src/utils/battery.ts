import { BatteryCapability, BatteryProperty, ChargingState, Disposable } from '@camera.ui/sdk';

import { Characteristic } from '../hap.js';

import type { BatteryInfoLike, LoggerService } from '@camera.ui/sdk';
import type { Service } from '../hap.js';

export function bindBatteryCharacteristics(service: Service, sensor: BatteryInfoLike, logger: LoggerService): Disposable {
  if (!service.testCharacteristic(Characteristic.BatteryLevel)) {
    service.addCharacteristic(Characteristic.BatteryLevel);
  }

  const update = (): void => {
    const level = sensor.getValue(BatteryProperty.Level) ?? 100;
    const low = (sensor.getValue(BatteryProperty.Low) ?? false) || level <= 10;
    service.getCharacteristic(Characteristic.BatteryLevel).updateValue(level);
    service
      .getCharacteristic(Characteristic.StatusLowBattery)
      .updateValue(low ? Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW : Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL);

    if (!sensor.hasCapability(BatteryCapability.Charging)) {
      return;
    }

    if (!service.testCharacteristic(Characteristic.ChargingState)) {
      logger.debug(`Adding ChargingState characteristic to ${service.displayName}`);
      service.addCharacteristic(Characteristic.ChargingState);
    }
    const charging = sensor.getValue(BatteryProperty.Charging) === ChargingState.Charging;
    service.getCharacteristic(Characteristic.ChargingState).updateValue(charging ? Characteristic.ChargingState.CHARGING : Characteristic.ChargingState.NOT_CHARGING);
  };

  update();
  const subscriptions = [sensor.onPropertyChanged.subscribe(update), sensor.onCapabilitiesChanged.subscribe(update)];
  return new Disposable(() => subscriptions.forEach((subscription) => subscription.dispose()));
}
