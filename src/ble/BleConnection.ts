/**
 * BleConnection.ts  (src/ble/BleConnection.ts)
 *
 * Eén actieve verbinding met een BLE-device.
 * Houdt zelf alle subscriptions bij, zodat ze bij het verbreken
 * altijd netjes opgeruimd worden (dat ging in de oude versie mis
 * bij een onverwachte disconnect).
 */

import { BleErrorCode, Device, Subscription } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { DEFAULT_MTU } from './BleConstants';

export class BleConnection {
  private subscriptions: Subscription[] = [];

  private constructor(private readonly device: Device) {}

  /** Verbinden, MTU onderhandelen en services ontdekken. */
  static async open(device: Device, requestedMtu: number): Promise<BleConnection> {
    let connected = await device.connect();

    // Grotere MTU = grotere BLE-berichten (minder chunks nodig)
    try {
      connected = await connected.requestMTU(requestedMtu);
    } catch (mtuError) {
      console.warn('[BLE] MTU-onderhandeling mislukt, standaardgrootte wordt gebruikt', mtuError);
    }

    await connected.discoverAllServicesAndCharacteristics();
    return new BleConnection(connected);
  }

  get id(): string {
    return this.device.id;
  }

  get mtu(): number {
    return this.device.mtu ?? DEFAULT_MTU;
  }

  /** Luister naar notify-berichten; de tekst wordt al als UTF-8 gedecodeerd. */
  monitor(serviceUuid: string, characteristicUuid: string, onText: (text: string) => void): void {
    const subscription = this.device.monitorCharacteristicForService(
      serviceUuid,
      characteristicUuid,
      (error, characteristic) => {
        if (error) {
          // 'Operation cancelled' komt gewoon bij het verbreken, niet loggen
          if (error.errorCode !== BleErrorCode.OperationCancelled) {
            console.warn('[BLE] monitor-fout:', error);
          }
          return;
        }
        if (characteristic?.value) {
          onText(Buffer.from(characteristic.value, 'base64').toString('utf-8'));
        }
      }
    );
    this.subscriptions.push(subscription);
  }

  onDisconnected(listener: () => void): void {
    this.subscriptions.push(this.device.onDisconnected(() => listener()));
  }

  async write(serviceUuid: string, characteristicUuid: string, data: Buffer): Promise<void> {
    await this.device.writeCharacteristicWithResponseForService(
      serviceUuid,
      characteristicUuid,
      data.toString('base64')
    );
  }

  /** Alleen de listeners opruimen (de verbinding is al weg). */
  dispose(): void {
    for (const subscription of this.subscriptions) subscription.remove();
    this.subscriptions = [];
  }

  /** Listeners opruimen én de verbinding verbreken. */
  async close(): Promise<void> {
    this.dispose();
    await this.device.cancelConnection();
  }
}
