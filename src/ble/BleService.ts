/**
 * BleService.ts  (src/ble/BleService.ts)
 *
 * Facade voor de rest van de app. Coördineert de andere klassen:
 *   - BleStateMachine   : in welke toestand zijn we, en wat mag nu?
 *   - PermissionManager : Android-permissies
 *   - BleConnection     : de actieve verbinding (schrijven/luisteren)
 *   - GameTransfer      : game in chunks versturen
 *
 * Nieuw t.o.v. de vorige versie:
 *  - elke actie gaat via de state machine, dus geen dubbele connect,
 *    geen twee games tegelijk, geen schrijven tijdens het verbinden
 *  - disconnect() kan ook tijdens scannen/verbinden (poging wordt afgebroken)
 *  - scan-timer wordt altijd opgeruimd
 *  - subscriptions worden ook bij een onverwachte disconnect opgeruimd
 */

import { BleManager, Device } from 'react-native-ble-plx';
import { Buffer } from 'buffer';
import {
  COMMAND_CHARACTERISTIC_UUID,
  DATA_CHARACTERISTIC_UUID,
  ESP32_DEVICE_NAME,
  GAME_CHARACTERISTIC_UUID,
  REQUESTED_MTU,
  SCAN_TIMEOUT_MS,
  SERVICE_UUID,
} from './BleConstants';
import { BleConnection } from './BleConnection';
import { BleState, BleStateMachine } from './BleStateMachine';
import { Emitter, Unsubscribe } from './Emitter';
import { GameTransfer, ProgressCallback } from './GameTransfer';
import { PermissionManager } from './PermissionManager';
import { Game } from './gameTypes';

// Zodat bestaande imports uit './BleService' blijven werken
export * from './BleConstants';
export type { BleState, ConnectionState } from './BleStateMachine';
export { toConnectionState } from './BleStateMachine';

/** Wordt gegooid als een verbindingspoging is afgebroken door disconnect(). */
export class BleAbortError extends Error {
  constructor() {
    super('Verbinden afgebroken');
    this.name = 'BleAbortError';
  }
}

/** Eén poging om te verbinden; kan halverwege worden afgebroken. */
class ConnectAttempt {
  cancelled = false;
  deviceId: string | null = null;
  cancelScan: (() => void) | null = null;

  cancel(): void {
    this.cancelled = true;
    this.cancelScan?.();
  }

  throwIfCancelled(): void {
    if (this.cancelled) throw new BleAbortError();
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export class BleServiceClass {
  private readonly manager: BleManager;
  private readonly machine: BleStateMachine;
  private readonly permissions = new PermissionManager();
  private readonly data = new Emitter<string>();
  private connection: BleConnection | null = null;
  private attempt: ConnectAttempt | null = null;
  private discovering = false;

  constructor(manager: BleManager = new BleManager(), debug = false) {
    this.manager = manager;
    this.machine = new BleStateMachine(debug);
  }

  // ---- Subscriptions voor de UI-laag ----
  onStateChange(listener: (state: BleState) => void): Unsubscribe {
    listener(this.machine.state);
    return this.machine.onTransition(({ to }) => listener(to));
  }

  onData(listener: (data: string) => void): Unsubscribe {
    return this.data.subscribe(listener);
  }

  getConnectionState(): BleState {
    return this.machine.state;
  }

  getLastError(): Error | null {
    return this.machine.lastError;
  }

  async discoverDevices(onDevice: (device: Device) => void): Promise<void> {
    if (this.discovering || this.attempt || this.connection) {
      throw new Error('Bluetooth is al bezig');
    }
    this.discovering = true;
    try {
      if (!(await this.permissions.requestBlePermissions())) {
        throw new Error('Bluetooth-permissies geweigerd');
      }
      const attempt = new ConnectAttempt();
      await this.scan(attempt, (device) => {
        onDevice(device);
        return false;
      });
    } finally {
      this.discovering = false;
    }
  }

  // ---- Verbinden ----
  async connectToDevice(target: string | Device = ESP32_DEVICE_NAME): Promise<void> {
    if (this.discovering) throw new Error('Wacht tot de Bluetooth-scan klaar is');
    if (!this.machine.send({ type: 'CONNECT' })) {
      throw new Error(`Verbinden kan niet in toestand '${this.machine.state}'`);
    }

    const attempt = new ConnectAttempt();
    this.attempt = attempt;

    try {
      // 1. Permissies
      const granted = await this.permissions.requestBlePermissions();
      attempt.throwIfCancelled();
      if (!granted) throw new Error('Bluetooth-permissies geweigerd');
      this.machine.send({ type: 'PERMISSIONS_GRANTED' });

      // 2. Scannen
      const device = typeof target === 'string'
        ? await this.scan(attempt, (candidate) => candidate.name === target)
        : target;
      if (!device) throw new Error(`'${target}' niet gevonden binnen ${SCAN_TIMEOUT_MS / 1000}s`);
      attempt.throwIfCancelled();
      attempt.deviceId = device.id;
      this.machine.send({ type: 'DEVICE_FOUND' });

      // 3. Verbinden + MTU + services
      const connection = await BleConnection.open(device, REQUESTED_MTU);
      if (attempt.cancelled) {
        await connection.close().catch(() => undefined);
        throw new BleAbortError();
      }

      this.connection = connection;
      connection.onDisconnected(() => this.handleUnexpectedDisconnect());
      connection.monitor(SERVICE_UUID, DATA_CHARACTERISTIC_UUID, (text) => this.data.emit(text));
      this.machine.send({ type: 'CONNECTION_READY' });
    } catch (err) {
      // Afgebroken door disconnect(): die regelt de toestand zelf
      if (attempt.cancelled) throw new BleAbortError();

      this.connection?.dispose();
      this.connection = null;
      if (attempt.deviceId) {
        // Geen half-open verbinding laten hangen
        this.manager.cancelDeviceConnection(attempt.deviceId).catch(() => undefined);
      }
      this.machine.send({ type: 'FAILURE', error: toError(err) });
      throw err;
    } finally {
      if (this.attempt === attempt) this.attempt = null;
    }
  }

  private scan(attempt: ConnectAttempt, matches: (device: Device) => boolean): Promise<Device | null> {
    return new Promise((resolve, reject) => {
      let finished = false;

      // Zorgt dat scan + timer altijd precies één keer worden gestopt
      const finish = (action: () => void) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        void Promise.resolve(this.manager.stopDeviceScan()).catch(() => undefined);
        attempt.cancelScan = null;
        action();
      };

      const timer = setTimeout(() => finish(() => resolve(null)), SCAN_TIMEOUT_MS);

      attempt.cancelScan = () => finish(() => reject(new BleAbortError()));

      try {
        const started = this.manager.startDeviceScan(null, null, (error, scanned) => {
          if (finished) return;
          if (error) finish(() => reject(error));
          else if (scanned && matches(scanned)) finish(() => resolve(scanned));
        });
        void Promise.resolve(started).catch((error) => finish(() => reject(error)));
      } catch (error) {
        finish(() => reject(error));
      }
    });
  }

  // ---- Verbreken ----
  async disconnect(): Promise<void> {
    const attempt = this.attempt;
    attempt?.cancel();

    if (!this.machine.send({ type: 'DISCONNECT' })) {
      // idle of error: niets om te verbreken, alleen de fout wissen
      this.machine.send({ type: 'RESET' });
      return;
    }

    // Tijdens permissies/scannen gaan we direct naar idle
    if (this.machine.state !== 'disconnecting') return;

    try {
      if (this.connection) await this.connection.close();
      else if (attempt?.deviceId) await this.manager.cancelDeviceConnection(attempt.deviceId);
    } catch (err) {
      console.warn('[BLE] Fout bij verbreken (genegeerd):', err);
    } finally {
      this.connection = null;
      this.machine.send({ type: 'DISCONNECTED' });
    }
  }

  private handleUnexpectedDisconnect(): void {
    this.connection?.dispose();
    this.connection = null;
    this.machine.send({ type: 'DISCONNECTED' });
  }

  // ---- Commando's sturen naar de ESP32 ----
  async sendCommand(command: string): Promise<void> {
    const connection = this.requireConnection();
    await connection.write(
      SERVICE_UUID,
      COMMAND_CHARACTERISTIC_UUID,
      Buffer.from(command, 'utf-8')
    );
  }

  // ---- Game naar de bal sturen (in stukjes) ----
  async sendGame(game: Game, onProgress?: ProgressCallback): Promise<void> {
    const connection = this.requireConnection();

    if (!this.machine.send({ type: 'SEND_GAME' })) {
      throw new Error(`Game versturen kan niet in toestand '${this.machine.state}'`);
    }

    const transfer = new GameTransfer((frame) =>
      connection.write(SERVICE_UUID, GAME_CHARACTERISTIC_UUID, frame)
    );

    try {
      await transfer.send(game, connection.mtu, onProgress);
      this.machine.send({ type: 'GAME_SENT' });
    } catch (err) {
      this.machine.send({ type: 'FAILURE', error: toError(err) });
      throw err;
    }
  }

  private requireConnection(): BleConnection {
    const state = this.machine.state;
    if (!this.connection || (state !== 'connected' && state !== 'sendingGame')) {
      throw new Error('Geen actieve verbinding');
    }
    return this.connection;
  }
}

// Singleton — dezelfde instantie in de hele app
export const BleService = new BleServiceClass();