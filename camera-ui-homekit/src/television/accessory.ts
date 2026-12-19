import { MediaPlayerKind, MediaPlayerProperty } from '@camera.ui/sdk';
import { createHash, randomBytes } from 'node:crypto';

import { accessoryName, applyInformation } from '../bridge/bridgedAccessory.js';
import { advertiserOf } from '../constants.js';
import { Accessory, AccessoryEventTypes, Categories, uuid } from '../hap.js';
import * as mac from '../utils/mac.js';
import { ServiceNameStore } from '../utils/serviceNames.js';
import { filterBindAddresses, publishedName, showSetupCodeWhileUnpaired, waitForPublish, withEntry } from '../utils/utils.js';
import { TelevisionServices } from './services.js';

import type { DeviceStorage, Disposable, JsonSchema, LoggerService, MediaPlayerControlLike, PluginAPI } from '@camera.ui/sdk';
import type { MacAddress, MDNSAdvertiser } from '../hap.js';
import type HomeKit from '../index.js';
import type { PluginStorageValues, TelevisionIdentity, TelevisionInputs } from '../types.js';

const AUDIO_KINDS = [MediaPlayerKind.Speaker, MediaPlayerKind.Receiver];

export class TelevisionAccessory {
  private api: PluginAPI;
  private logger: LoggerService;
  private storage: DeviceStorage<PluginStorageValues>;
  private publishedExternalAccessories: Map<MacAddress, Accessory>;
  private groups: Map<string, string>;
  private instanceId: Promise<string | undefined>;
  private names: ServiceNameStore;

  private accessory?: Accessory;
  private services?: TelevisionServices;
  private address?: MacAddress;
  private port?: number;
  private active = false;
  private published = false;
  private group?: string;
  private queue = Promise.resolve();
  private publishing?: Promise<void>;
  private subscriptions: Disposable[];

  constructor(
    platform: HomeKit,
    private player: MediaPlayerControlLike,
  ) {
    this.api = platform.api;
    this.logger = platform.logger;
    this.storage = platform.storage;
    this.publishedExternalAccessories = platform.publishedExternalAccessories;
    this.groups = platform.televisionGroups;
    this.instanceId = platform.instanceId();
    this.names = new ServiceNameStore(this.storage, this.logger, `tv-${player.id}`);

    this.subscriptions = [
      player.onPropertyChanged.subscribe(({ property }) => {
        if (property === MediaPlayerProperty.Kind) this.update();
      }),
      player.onDeviceInfoChanged.subscribe(() => {
        this.run(() => this.updateDevice());
      }),
    ];
  }

  public update(): Promise<void> {
    return this.run(() => this.follow());
  }

  public republish(): Promise<void> {
    this.publishing = this.run(async () => {
      if (!this.active) return;
      await this.unpublish();
      await this.publish(true);
    });
    return this.publishing;
  }

  public remove(): Promise<void> {
    this.unsubscribe();
    return this.run(() => this.drop());
  }

  public teardown(): Promise<void> {
    this.unsubscribe();
    return this.run(async () => {
      if (this.published) this.logger.log(`Stopping TV ${this.name}...`);
      await this.unpublish();
    });
  }

  private get name(): string {
    return accessoryName(this.player);
  }

  private get advertiser(): MDNSAdvertiser {
    return advertiserOf(this.storage.values.bridgeAdvertiser);
  }

  private run(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(task).catch((error: unknown) => this.logger.error(`Could not update the TV ${this.name}`, error));
    return this.queue;
  }

  private unsubscribe(): void {
    this.subscriptions.forEach((subscription) => subscription.dispose());
  }

  private async follow(): Promise<void> {
    const kind = this.player.getValue(MediaPlayerProperty.Kind);
    const tv = kind === undefined || !AUDIO_KINDS.includes(kind);
    if (tv === this.active) {
      if (!tv) this.logger.log(`Media player ${this.name} is a ${kind} and stays out of Home`);
      return;
    }

    if (!tv) {
      await this.drop();
      return;
    }

    this.active = true;
    await this.settleIdentity();
    this.group = this.groupLabel();
    this.groups.set(this.player.id, this.group);
    for (const schema of this.settings()) await this.storage.addSchema(schema);
    this.publishing = this.publish();
    await this.publishing;
  }

  private async drop(): Promise<void> {
    if (!this.active) return;
    this.active = false;

    this.logger.log(`Removing TV ${this.name}...`);
    this.groups.delete(this.player.id);
    await this.forget();
    await this.saveInputs(undefined);
    await this.names.forget();
    for (const { key } of this.settings()) await this.storage.removeSchema(key);
  }

  private async resetPairing(): Promise<void> {
    if (!this.active) return;

    this.logger.log(`Reset pairing of TV ${this.name}...`);
    await this.forget();
    await this.publish();
  }

  private async forget(): Promise<void> {
    await this.unpublish();
    const identity = this.identity();
    if (identity) Accessory.cleanupAccessoryData(identity.address);
    await this.saveIdentity(undefined);
    this.port = undefined;
  }

  private async updateDevice(): Promise<void> {
    if (!this.active) return;

    const name = this.name;
    if (this.accessory) applyInformation(this.accessory, name, this.player, this.names);
    this.services?.rename(name);
    await this.regroup();
  }

  private async regroup(): Promise<void> {
    const group = this.groupLabel();
    if (group === this.group) return;

    this.group = group;
    this.groups.set(this.player.id, group);
    for (const schema of this.settings()) await this.storage.changeSchema(schema.key, schema);
  }

  private groupLabel(): string {
    const taken = [...this.groups].some(([sensorId, group]) => sensorId !== this.player.id && group === this.name);
    const address = this.identity()?.address;
    if (!taken || !address) return this.name;
    // the suffix hap adds to the published name, the Home app lists the TV under it while pairing
    return `${this.name} ${createHash('sha512').update(address).digest('hex').slice(0, 4).toUpperCase()}`;
  }

  private async publish(republish?: boolean): Promise<void> {
    try {
      const identity = await this.settleIdentity();
      if (this.publishedExternalAccessories.has(identity.address)) {
        throw new Error(`TV ${this.name} experienced an address collision.`);
      }

      this.logger.log(`${republish ? 'Republishing' : 'Publishing'} TV ${this.name} (${this.advertiser})`);
      const accessory = this.setupAccessory(identity);
      accessory.on(AccessoryEventTypes.LISTENING, (port: number) => {
        this.port = port;
        this.logger.debug(`TV ${this.name} is running on port ${port}`);
      });
      showSetupCodeWhileUnpaired(accessory, this.logger, `the TV ${this.name}`, identity.pin);

      const addresses = filterBindAddresses(await this.api.coreManager.getServerAddresses(), this.logger);
      await accessory.publish({
        username: identity.address,
        pincode: identity.pin,
        category: Categories.TELEVISION,
        port: this.port,
        bind: addresses.length ? addresses : ['0.0.0.0'],
        addIdentifyingMaterial: true,
        advertiser: this.advertiser,
      });

      this.publishedExternalAccessories.set(identity.address, accessory);
      this.address = identity.address;
      this.published = true;
    } catch (error) {
      this.logger.error(`Error publishing TV ${this.name}`, error);
      // keep the pairing
      await this.unpublish();
    }
  }

  private async unpublish(): Promise<void> {
    const accessory = this.accessory;
    if (!accessory) return;

    this.published = false;
    try {
      await accessory.unpublish();
    } finally {
      this.services?.dispose();
      this.services = undefined;
      accessory.removeAllListeners();
      this.accessory = undefined;
      if (this.address && this.publishedExternalAccessories.get(this.address) === accessory) {
        this.publishedExternalAccessories.delete(this.address);
      }
    }
  }

  private setupAccessory(identity: TelevisionIdentity): Accessory {
    const accessory = new Accessory(publishedName(this.name), uuid.generate(`${identity.republishId}-${this.player.id}`));
    accessory.category = Categories.TELEVISION;
    accessory.on(AccessoryEventTypes.IDENTIFY, () => this.logger.debug(`TV ${this.name} identified!`));
    applyInformation(accessory, this.name, this.player, this.names);

    this.services = new TelevisionServices(
      accessory,
      this.player,
      this.name,
      this.inputs(),
      (inputs) => {
        this.saveInputs(inputs).catch((error: unknown) => this.logger.error(`Could not save the inputs of the TV ${this.name}`, error));
      },
      this.names,
      this.logger,
    );
    this.accessory = accessory;
    return accessory;
  }

  private async settleIdentity(): Promise<TelevisionIdentity> {
    const instanceId = await this.instanceId;
    const stored = this.identity();
    if (stored && (!instanceId || stored.seenInstanceId === instanceId)) {
      return stored;
    }

    if (stored?.seenInstanceId) {
      Accessory.cleanupAccessoryData(stored.address);
      this.logger.attention(`camera.ui runs on a copy of another server, so the TV ${this.name} has a new identity. Pair it again in the Home app.`);
    }

    const identity = stored && !stored.seenInstanceId ? { ...stored, seenInstanceId: instanceId } : createIdentity(this.player.id, instanceId);
    await this.saveIdentity(identity);
    return identity;
  }

  private identity(): TelevisionIdentity | undefined {
    return this.storage.values.televisions?.[this.player.id];
  }

  private async saveIdentity(identity: TelevisionIdentity | undefined): Promise<void> {
    await this.storage.setInternalValue('televisions', withEntry(this.storage.values.televisions, this.player.id, identity));
  }

  private inputs(): TelevisionInputs {
    return this.storage.values.televisionInputs?.[this.player.id] ?? {};
  }

  private async saveInputs(inputs: TelevisionInputs | undefined): Promise<void> {
    await this.storage.setInternalValue('televisionInputs', withEntry(this.storage.values.televisionInputs, this.player.id, inputs));
  }

  private settings(): JsonSchema[] {
    const key = (field: string) => `tv-${this.player.id}-${field}`;
    const group = this.group;
    return [
      {
        type: 'string',
        key: key('qrCode'),
        title: 'QR Code',
        description: 'Scan in the Home app to pair the TV.',
        format: 'qrCode',
        group,
        readonly: true,
        onGet: async () => {
          await waitForPublish(this.publishing);
          return this.published ? (this.accessory?.setupURI() ?? '') : '';
        },
      },
      {
        type: 'string',
        key: key('pin'),
        title: 'PIN',
        description: 'Manual pairing code for the Home app.',
        group,
        readonly: true,
        onGet: async () => {
          return this.identity()?.pin ?? '';
        },
      },
      {
        type: 'button',
        key: key('reset'),
        title: 'Reset Pairing',
        description: 'Unpair and generate a new pairing code.',
        group,
        color: 'danger',
        onSet: async () => {
          this.publishing = this.run(() => this.resetPairing());
          await this.publishing;
          await this.run(() => this.regroup());
        },
      },
    ];
  }
}

function createIdentity(sensorId: string, seenInstanceId: string | undefined): TelevisionIdentity {
  const republishId = randomBytes(8).toString('hex');
  return { address: mac.generate(`${republishId}-${sensorId}`), pin: mac.randomPinCode(), republishId, seenInstanceId };
}
