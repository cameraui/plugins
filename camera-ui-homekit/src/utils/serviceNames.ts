import { Characteristic } from '../hap.js';
import { withEntry } from './utils.js';

import type { DeviceStorage, LoggerService } from '@camera.ui/sdk';
import type { CharacteristicValue, Service } from '../hap.js';
import type { ServiceName, ServiceNames } from '../types.js';

export class ServiceNameStore {
  constructor(
    private storage: DeviceStorage<{ serviceNames?: ServiceNames }>,
    private logger: LoggerService,
    private scope?: string,
  ) {}

  public keep(service: Service, name = service.displayName): void {
    const key = this.key(service);
    const saved = this.storage.values.serviceNames?.[key];
    if (saved && saved.replaces !== name) {
      this.save(key, undefined);
    }

    if (!service.testCharacteristic(Characteristic.ConfiguredName)) {
      service.addOptionalCharacteristic(Characteristic.ConfiguredName);
    }
    service
      .getCharacteristic(Characteristic.ConfiguredName)
      .updateValue(saved?.replaces === name ? saved.name : name)
      .onSet((value: CharacteristicValue) => {
        this.save(key, value === name ? undefined : { name: value as string, replaces: name });
      });
  }

  public async forget(): Promise<void> {
    const prefix = `${this.scope}/`;
    const names = Object.entries(this.storage.values.serviceNames ?? {}).filter(([key]) => !key.startsWith(prefix));
    await this.write(Object.fromEntries(names));
  }

  private key(service: Service): string {
    const key = `${service.UUID}/${service.subtype ?? ''}`;
    return this.scope ? `${this.scope}/${key}` : key;
  }

  private save(key: string, entry: ServiceName | undefined): void {
    this.write(withEntry(this.storage.values.serviceNames, key, entry)).catch((error: unknown) => {
      this.logger.error('Could not save a name set in the Home app', error);
    });
  }

  private async write(names: ServiceNames): Promise<void> {
    await this.storage.setInternalValue('serviceNames', Object.keys(names).length ? names : undefined);
  }
}
