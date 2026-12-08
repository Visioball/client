/**
 * BleService.ts  (src/ble/BleService.ts)
 *
 * Nieuw t.o.v. de vorige versie:
 *  - echte naam en UUIDs van de ESP32
 *  - MTU-onderhandeling (grotere BLE-berichten)
 *  - sendGame(): stuurt een Game-JSON in stukjes (chunks) naar de bal
 *
 * Protocol op de GAME-characteristic (elk bericht begint met 1 teken):
 *   'B' + lengte in bytes   -> begin van een game
 *   'D' + data              -> een stukje van de JSON (herhaald)
 *   'E'                     -> einde, de bal controleert de lengte
 */

import { BleManager, Device, Characteristic, Subscription } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import { PermissionsAndroid, Platform } from 'react-native';
import { Game } from './gameTypes';

export const ESP32_DEVICE_NAME = 'ESP32-S3-TEST';
export const SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const DATA_CHARACTERISTIC_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8'; // notify (bal -> app)
export const COMMAND_CHARACTERISTIC_UUID = '1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e'; // write (app -> bal)
export const GAME_CHARACTERISTIC_UUID = '6d2f3a10-8b5e-4c1a-9f47-2e8d5a7c1b93'; // write (game data, app -> bal)

const REQUESTED_MTU = 185;

type ConnectionState = 'disconnected' | 'scanning' | 'connecting' | 'connected';

class BleServiceClass {
  private manager: BleManager;
  private device: Device | null = null;
  private dataSubscription: Subscription | null = null;
  private stateListeners: Set<(state: ConnectionState) => void> = new Set();
  private dataListeners: Set<(data: string) => void> = new Set();
  private currentState: ConnectionState = 'disconnected';

  constructor() {
    this.manager = new BleManager();
  }

  // ---- Permissions (Android 12+ vereist runtime permissions) ----
  async requestPermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;

    if (Platform.Version >= 31) {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      return Object.values(granted).every(
        (result) => result === PermissionsAndroid.RESULTS.GRANTED
      );
    } else {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    }
  }

  // ---- State/data subscriptions voor de UI-laag ----
  onStateChange(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    listener(this.currentState);
    return () => this.stateListeners.delete(listener);
  }

  onData(listener: (data: string) => void): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  private setState(state: ConnectionState) {
    this.currentState = state;
    this.stateListeners.forEach((l) => l(state));
  }

  // ---- Scannen en verbinden ----
  async connectToDevice(deviceName: string = ESP32_DEVICE_NAME): Promise<void> {
    const permitted = await this.requestPermissions();
    if (!permitted) throw new Error('Bluetooth-permissies geweigerd');

    this.setState('scanning');

    return new Promise((resolve, reject) => {
      this.manager.startDeviceScan(null, null, async (error, scannedDevice) => {
        if (error) {
          this.setState('disconnected');
          reject(error);
          return;
        }

        if (scannedDevice?.name === deviceName) {
          this.manager.stopDeviceScan();
          this.setState('connecting');

          try {
            let connected = await scannedDevice.connect();

            // Grotere MTU = grotere BLE-berichten (minder chunks nodig)
            try {
              connected = await connected.requestMTU(REQUESTED_MTU);
            } catch (mtuError) {
              console.warn('MTU-onderhandeling mislukt, standaardgrootte wordt gebruikt', mtuError);
            }

            await connected.discoverAllServicesAndCharacteristics();
            this.device = connected;
            this.setState('connected');
            this.subscribeToData();

            connected.onDisconnected(() => {
              this.setState('disconnected');
              this.device = null;
            });

            resolve();
          } catch (err) {
            this.setState('disconnected');
            reject(err);
          }
        }
      });

      // Stop scan na 10s als niets gevonden
      setTimeout(() => {
        if (this.currentState === 'scanning') {
          this.manager.stopDeviceScan();
          this.setState('disconnected');
          reject(new Error('Device niet gevonden binnen 10s'));
        }
      }, 10000);
    });
  }

  async disconnect(): Promise<void> {
    if (this.device) {
      await this.device.cancelConnection();
      this.device = null;
    }
    this.dataSubscription?.remove();
    this.setState('disconnected');
  }

  // ---- Data ontvangen via notify ----
  private subscribeToData() {
    if (!this.device) return;

    this.dataSubscription = this.device.monitorCharacteristicForService(
      SERVICE_UUID,
      DATA_CHARACTERISTIC_UUID,
      (error: Error | null, characteristic: Characteristic | null) => {
        if (error) {
          console.warn('BLE monitor error:', error);
          return;
        }
        if (characteristic?.value) {
          const decoded = Buffer.from(characteristic.value, 'base64').toString('utf-8');
          this.dataListeners.forEach((l) => l(decoded));
        }
      }
    );
  }

  // ---- Commando's sturen naar de ESP32 ----
  async sendCommand(command: string): Promise<void> {
    if (!this.device) throw new Error('Geen actieve verbinding');

    const base64Command = Buffer.from(command, 'utf-8').toString('base64');
    await this.device.writeCharacteristicWithResponseForService(
      SERVICE_UUID,
      COMMAND_CHARACTERISTIC_UUID,
      base64Command
    );
  }

  // ---- Game naar de bal sturen (in stukjes) ----
  async sendGame(
    game: Game,
    onProgress?: (sentBytes: number, totalBytes: number) => void
  ): Promise<void> {
    if (!this.device) throw new Error('Geen actieve verbinding');

    // Werk met bytes (niet tekens), zodat ook speciale tekens goed gaan
    const payload = Buffer.from(JSON.stringify(game), 'utf-8');

    // 3 bytes ATT-overhead en 1 byte voor ons eigen type-teken
    const mtu = this.device.mtu ?? 23;
    const chunkSize = Math.max(1, mtu - 3 - 1);

    await this.writeGameFrame('B', Buffer.from(String(payload.length), 'ascii'));

    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      await this.writeGameFrame('D', payload.subarray(offset, offset + chunkSize));
      onProgress?.(Math.min(offset + chunkSize, payload.length), payload.length);
    }

    await this.writeGameFrame('E', Buffer.alloc(0));
  }

  private async writeGameFrame(type: 'B' | 'D' | 'E', body: Buffer): Promise<void> {
    if (!this.device) throw new Error('Geen actieve verbinding');
    const frame = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    await this.device.writeCharacteristicWithResponseForService(
      SERVICE_UUID,
      GAME_CHARACTERISTIC_UUID,
      frame.toString('base64')
    );
  }

  getConnectionState(): ConnectionState {
    return this.currentState;
  }
}

// Singleton — dezelfde instantie in de hele app
export const BleService = new BleServiceClass();
