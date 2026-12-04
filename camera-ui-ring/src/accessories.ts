import { createSensor, locationUnits } from './devices.js';

import type { AdoptedSensor, DiscoveredSensor, Sensor } from '@camera.ui/sdk';
import type { BoundSensor, Family, SensorContext, Subscription, Target, Unit } from './devices.js';
import type { Location } from './ring-client-api.js';

interface Address {
  family: Family;
  unitId: string;
  kind: string;
}

interface AdoptedEntry extends Address {
  bound: BoundSensor;
  target?: Target;
  subscriptions: Subscription[];
}

const FAMILIES: Family[] = ['alarm', 'chime', 'intercom', 'mode'];

export class RingAccessories {
  private readonly units = new Map<string, Unit>();
  private readonly adopted = new Map<string, AdoptedEntry>();
  private loaded = false;
  private generation = 0;

  constructor(private readonly context: SensorContext) {}

  public discover(): DiscoveredSensor[] {
    return [...this.units.values()].flatMap((unit) =>
      unit.channels.map((channel, index) => ({
        id: nativeId({ family: unit.family, unitId: unit.id, kind: channel.kind }),
        name: channel.label,
        type: channel.type,
        device: unit.device,
        primary: index === 0,
      })),
    );
  }

  public adopt(record: AdoptedSensor): Sensor<any, any, any> | undefined {
    const address = parseNativeId(record.nativeId);
    const options = { nativeId: record.nativeId, capabilities: record.capabilities, propertySpecs: record.propertySpecs };
    const bound = address && createSensor(address.family, address.kind, record.name, options, this.context);
    if (!address || !bound) {
      this.context.logger.warn(`Adopted sensor "${record.name}" is no Ring device this plugin knows, it stays disconnected`);
      return undefined;
    }
    const entry: AdoptedEntry = { ...address, bound, subscriptions: [] };
    this.adopted.set(record.nativeId, entry);
    this.apply(entry);
    return bound.sensor;
  }

  public unadopt(nativeId: string): void {
    const entry = this.adopted.get(nativeId);
    if (entry) unbind(entry);
    this.adopted.delete(nativeId);
  }

  public async load(locations: Location[]): Promise<void> {
    const generation = ++this.generation;
    const units = (await Promise.all(locations.map(locationUnits))).flat();
    if (generation !== this.generation) return;
    this.units.clear();
    for (const unit of units) this.units.set(unitKey(unit), unit);
    this.loaded = true;
    for (const entry of this.adopted.values()) this.apply(entry);
  }

  public disconnect(): void {
    this.generation++;
    this.loaded = false;
    this.units.clear();
    for (const entry of this.adopted.values()) this.apply(entry);
  }

  private apply(entry: AdoptedEntry): void {
    const { sensor } = entry.bound;
    if (!this.loaded) {
      unbind(entry);
      sensor.setSourceState('unavailable');
      return;
    }
    const unit = this.units.get(unitKey({ family: entry.family, id: entry.unitId }));
    const index = unit ? unit.channels.findIndex((channel) => channel.kind === entry.kind) : -1;
    if (!unit || index < 0) {
      unbind(entry);
      sensor.setSourceState('removed');
      return;
    }
    sensor.setSourceState('connected');
    sensor.setDeviceInfo(unit.device, { primary: index === 0 });
    // a new connection brings new ring objects, the old ones stay silent
    if (entry.target === unit.target) return;
    unbind(entry);
    entry.target = unit.target;
    entry.subscriptions = entry.bound.bind(unit.target);
  }
}

function unbind(entry: AdoptedEntry): void {
  for (const subscription of entry.subscriptions) subscription.unsubscribe();
  entry.subscriptions = [];
  entry.target = undefined;
}

function unitKey({ family, id }: Pick<Unit, 'family' | 'id'>): string {
  return `${family}:${id}`;
}

function nativeId({ family, unitId, kind }: Address): string {
  return `${family}:${unitId}:${kind}`;
}

function parseNativeId(id: string): Address | undefined {
  const first = id.indexOf(':');
  const last = id.lastIndexOf(':');
  if (first < 0 || last <= first) return undefined;
  const family = id.slice(0, first) as Family;
  if (!FAMILIES.includes(family)) return undefined;
  return { family, unitId: id.slice(first + 1, last), kind: id.slice(last + 1) };
}
