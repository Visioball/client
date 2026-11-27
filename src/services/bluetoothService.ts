import AsyncStorage from '@react-native-async-storage/async-storage';
import { PermissionsAndroid, Platform } from 'react-native';
import type {
    BleManager as BleManagerType,
    Characteristic,
    Device,
    Service,
    Subscription,
} from 'react-native-ble-plx';

import { BallDevice } from '../types/bluetooth';
import { STORAGE_KEYS } from '../utils/storage';

const SCAN_DURATION_MS = 8000;
const DISCONNECT_TIMEOUT_MS = 5000;
const ADVERTISING_RECOVERY_MS = 1500;
const BATTERY_POLL_INTERVAL_MS = 1500;
const CONFIGURATION_CHUNK_BYTES = 20;
const CONFIGURATION_TIMEOUT_MS = 5100;
export const TARGET_BLE_DEVICE_NAME = 'Visioball';
export const COMMAND_SERVICE_UUID        = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const COMMAND_CHARACTERISTIC_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
export const BATTERY_CHARACTERISTIC_UUID = 'a1b2c3d4-1111-2222-3333-abcdefabcdef';

const ALLOWED_COMMANDS = new Set([
  'ON', 'OFF', 'SLEEP', 'WAKE', 'PLAY', 'PAUSE', 'NEXT', 'PREV', 'PING', 'PING_STOP',
  'SONG1', 'SONG2', 'SONG3', 'SONG4', 'SONG5',
]);
const ALLOWED_PATTERNS = [
  /^MODE:[0-6]$/,
  /^VOL:(100|[0-9]{1,2})$/,
  /^FREQ:\d+(\.\d+)?$/,
];

function validateCommand(command: string): void {
  if (ALLOWED_COMMANDS.has(command)) return;
  if (ALLOWED_PATTERNS.some(p => p.test(command))) return;
  throw new Error(`Command "${command}" is not permitted. Allowed: MODE:0-6, ON, OFF, SLEEP, WAKE, PLAY, PAUSE, NEXT, PREV, PING, PING_STOP, VOL:<0-100>, FREQ:<hz>`);
}
type BleRuntime = typeof import('react-native-ble-plx');
export type BluetoothSessionSnapshot = {
  batteryIsCharging: boolean | null;
  batteryLevel: number | null;
  connectedDevice: BallDevice | null;
  isConnected: boolean;
  canSendCommands: boolean;
};

type ScanCandidate = {
  device: BallDevice;
  rank: number;
};

type WebBluetoothCharacteristic = {
  value: DataView | null;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<WebBluetoothCharacteristic>;
  writeValueWithResponse?: (value: BufferSource) => Promise<void>;
  writeValue?: (value: BufferSource) => Promise<void>;
  addEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
};

type WebBluetoothDevice = {
  id: string;
  name: string | null;
  gatt: {
    connected: boolean;
    connect(): Promise<{ getPrimaryService(uuid: string): Promise<{
      getCharacteristic(uuid: string): Promise<WebBluetoothCharacteristic>;
    }> }>;
    disconnect(): void;
  } | null;
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void;
};

type WebBluetoothApi = {
  requestDevice(options: {
    filters: { name: string }[];
    optionalServices: string[];
  }): Promise<WebBluetoothDevice>;
};

let bleRuntime: BleRuntime | null = null;
let bleManager: BleManagerType | null = null;
let connectedDevice: Device | null = null;
let webDevice: WebBluetoothDevice | null = null;
let webConnectedDevice: BallDevice | null = null;
let webCommandCharacteristic: WebBluetoothCharacteristic | null = null;
let webBatteryCharacteristic: WebBluetoothCharacteristic | null = null;
let webDisconnectListenerDevice: WebBluetoothDevice | null = null;
let lastKnownDeviceId: string | null = null;
let lastDisconnectAt = 0;
let connectionGeneration = 0;
let commandWriteQueue: Promise<void> = Promise.resolve();
const verifiedDeviceIds = new Set<string>();
let disconnectSubscription: Subscription | null = null;
let batterySubscription: Subscription | null = null;
let batteryPollInterval: ReturnType<typeof setInterval> | null = null;
const sessionListeners = new Set<() => void>();
let sessionSnapshot: BluetoothSessionSnapshot = {
  batteryIsCharging: null,
  batteryLevel: null,
  connectedDevice: null,
  isConnected: false,
  canSendCommands: Boolean(COMMAND_SERVICE_UUID && COMMAND_CHARACTERISTIC_UUID),
};

function updateSessionSnapshot() {
  sessionSnapshot = {
    batteryIsCharging: sessionSnapshot.batteryIsCharging,
    batteryLevel: sessionSnapshot.batteryLevel,
    connectedDevice: connectedDevice ? toBallDevice(connectedDevice) : webConnectedDevice,
    isConnected: connectedDevice !== null || webConnectedDevice !== null,
    canSendCommands: Boolean(COMMAND_SERVICE_UUID && COMMAND_CHARACTERISTIC_UUID),
  };
}

function emitSessionChange() {
  sessionListeners.forEach((listener) => listener());
}

function clearDisconnectSubscription() {
  disconnectSubscription?.remove();
  disconnectSubscription = null;
}

function clearBatterySubscription() {
  batterySubscription?.remove();
  batterySubscription = null;

  if (batteryPollInterval) {
    clearInterval(batteryPollInterval);
    batteryPollInterval = null;
  }
}

function setBatteryInfo(nextBatteryInfo: { batteryIsCharging?: boolean | null; batteryLevel?: number | null }) {
  const hasBatteryIsCharging = Object.prototype.hasOwnProperty.call(nextBatteryInfo, 'batteryIsCharging');
  const hasBatteryLevel = Object.prototype.hasOwnProperty.call(nextBatteryInfo, 'batteryLevel');

  sessionSnapshot = {
    ...sessionSnapshot,
    batteryIsCharging:
      hasBatteryIsCharging
        ? nextBatteryInfo.batteryIsCharging ?? null
        : sessionSnapshot.batteryIsCharging,
    batteryLevel:
      hasBatteryLevel
        ? nextBatteryInfo.batteryLevel ?? null
        : sessionSnapshot.batteryLevel,
  };
  emitSessionChange();
}

function setConnectedDevice(nextDevice: Device | null) {
  connectionGeneration += 1;
  connectedDevice = nextDevice;

  if (nextDevice && hasExactTargetName(nextDevice)) {
    lastKnownDeviceId = nextDevice.id;
    void AsyncStorage.setItem(STORAGE_KEYS.LAST_DEVICE_ID, nextDevice.id);
  }

  updateSessionSnapshot();

  clearDisconnectSubscription();
  clearBatterySubscription();

  if (!nextDevice) {
    sessionSnapshot = {
      ...sessionSnapshot,
      batteryIsCharging: null,
      batteryLevel: null,
    };
  }

  if (nextDevice) {
    disconnectSubscription = getBleManager().onDeviceDisconnected(nextDevice.id, () => {
      setConnectedDevice(null);
    });
  }

  emitSessionChange();
}

function refreshConnectedDevice(nextDevice: Device) {
  connectedDevice = nextDevice;

  if (hasExactTargetName(nextDevice)) {
    lastKnownDeviceId = nextDevice.id;
    void AsyncStorage.setItem(STORAGE_KEYS.LAST_DEVICE_ID, nextDevice.id);
  }

  updateSessionSnapshot();
  emitSessionChange();
}

function base64ToBytes(value: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const cleanValue = value.replace(/=+$/, '');
  const bytes: number[] = [];

  for (let index = 0; index < cleanValue.length; index += 4) {
    const first = alphabet.indexOf(cleanValue[index] ?? 'A');
    const second = alphabet.indexOf(cleanValue[index + 1] ?? 'A');
    const third = alphabet.indexOf(cleanValue[index + 2] ?? 'A');
    const fourth = alphabet.indexOf(cleanValue[index + 3] ?? 'A');
    const chunk = (first << 18) | (second << 12) | ((third & 63) << 6) | (fourth & 63);

    bytes.push((chunk >> 16) & 255);

    if (index + 2 < cleanValue.length) {
      bytes.push((chunk >> 8) & 255);
    }

    if (index + 3 < cleanValue.length) {
      bytes.push(chunk & 255);
    }
  }

  return Uint8Array.from(bytes);
}

function decodeBatteryInfo(value: string | null | undefined): {
  batteryIsCharging?: boolean | null;
  batteryLevel?: number | null;
} | null {
  if (!value) {
    return null;
  }

  const bytes = base64ToBytes(value);
  if (bytes.length === 0) {
    return null;
  }

  const textValue = String.fromCharCode(...bytes).trim();
  const normalizedText = textValue.toLowerCase();
  const chargingMatch = normalizedText.match(/^charging\s*:\s*(true|false)$/);
  if (chargingMatch) {
    return {
      batteryIsCharging: chargingMatch[1] === 'true',
    };
  }

  const batteryPercentMatch = normalizedText.match(/^bat%\s*:\s*(\d{1,3})$/);
  if (batteryPercentMatch) {
    return {
      batteryLevel: Math.max(0, Math.min(100, Number.parseInt(batteryPercentMatch[1], 10))),
    };
  }

  const batteryIsCharging =
    normalizedText.includes('not charging') ||
    normalizedText.includes('not_charging') ||
    normalizedText.includes('notcharging') ||
    normalizedText.includes('discharging') ||
    normalizedText.includes('charging:false') ||
    normalizedText.includes('"charging":false')
      ? false
      : normalizedText.includes('"charging":true') ||
          normalizedText.includes('charging:true') ||
          normalizedText.includes('charging')
        ? true
        : null;

  const numericMatch = textValue.match(/(?:bat%\s*:\s*)?(\d{1,3})/i);
  const numericValue = numericMatch ? Number.parseInt(numericMatch[1], 10) : Number.NaN;
  const rawValue = Number.isFinite(numericValue) ? numericValue : bytes.length === 1 ? bytes[0] : null;
  const batteryLevel = rawValue === null ? null : Math.max(0, Math.min(100, rawValue));

  const batteryInfo: {
    batteryIsCharging?: boolean | null;
    batteryLevel?: number | null;
  } = {};

  if (batteryIsCharging !== null) {
    batteryInfo.batteryIsCharging = batteryIsCharging;
  }

  if (batteryLevel !== null) {
    batteryInfo.batteryLevel = batteryLevel;
  }

  return Object.keys(batteryInfo).length > 0 ? batteryInfo : null;
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1] ?? 0;
    const third = bytes[index + 2] ?? 0;
    const chunk = (first << 16) | (second << 8) | third;

    result += alphabet[(chunk >> 18) & 63];
    result += alphabet[(chunk >> 12) & 63];
    result += index + 1 < bytes.length ? alphabet[(chunk >> 6) & 63] : '=';
    result += index + 2 < bytes.length ? alphabet[chunk & 63] : '=';
  }

  return result;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isOperationCancelledError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return error.message.toLowerCase().includes('cancel');
}

function encodeCommandPayload(command: string): string {
  if (typeof TextEncoder !== 'undefined') {
    return bytesToBase64(new TextEncoder().encode(command));
  }

  return bytesToBase64(Uint8Array.from(command.split('').map((char) => char.charCodeAt(0) & 0xff)));
}

function getBleRuntime(): BleRuntime {
  if (Platform.OS === 'web') {
    throw new Error('Use the browser Web Bluetooth implementation on web.');
  }

  if (bleRuntime) {
    return bleRuntime;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Load lazily so unsupported builds do not crash on import.
    bleRuntime = require('react-native-ble-plx') as BleRuntime;
    return bleRuntime;
  } catch {
    throw new Error(
      'Bluetooth support could not be loaded. Build and open a native development build first.'
    );
  }
}

export function getWebBluetoothAvailability(): 'supported' | 'insecure' | 'unsupported' {
  const bluetooth = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { bluetooth?: WebBluetoothApi }).bluetooth : undefined;
  if (typeof bluetooth?.requestDevice === 'function') return 'supported';
  return typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : 'unsupported';
}

function getWebBluetooth(): WebBluetoothApi {
  const availability = getWebBluetoothAvailability();
  if (availability === 'insecure') {
    throw new Error('Web Bluetooth requires a secure page. Use localhost or HTTPS.');
  }
  if (availability === 'unsupported') {
    throw new Error('This browser does not provide the Web Bluetooth API. Use a compatible Bluetooth browser or a native development build.');
  }
  return (navigator as Navigator & { bluetooth: WebBluetoothApi }).bluetooth;
}

function applyWebBatteryValue(value: DataView | null): void {
  if (!value) return;
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  const batteryInfo = decodeBatteryInfo(bytesToBase64(bytes));
  if (batteryInfo) setBatteryInfo(batteryInfo);
}

function handleWebDisconnect(): void {
  connectionGeneration += 1;
  webConnectedDevice = null;
  webCommandCharacteristic = null;
  webBatteryCharacteristic = null;
  setBatteryInfo({ batteryIsCharging: null, batteryLevel: null });
  updateSessionSnapshot();
  emitSessionChange();
}

async function connectToWebBall(device: BallDevice): Promise<boolean> {
  const selectedDevice = webDevice;
  if (!selectedDevice || selectedDevice.id !== device.id || !selectedDevice.gatt) {
    throw new Error('Select the Visioball again before connecting.');
  }

  if (selectedDevice.gatt.connected && webConnectedDevice?.id === device.id) return true;

  const server = await selectedDevice.gatt.connect();
  const service = await server.getPrimaryService(COMMAND_SERVICE_UUID);
  webCommandCharacteristic = await service.getCharacteristic(COMMAND_CHARACTERISTIC_UUID);
  connectionGeneration += 1;
  webConnectedDevice = {
    id: selectedDevice.id,
    name: selectedDevice.name ?? TARGET_BLE_DEVICE_NAME,
    localName: selectedDevice.name,
    rssi: null,
  };

  if (webDisconnectListenerDevice !== selectedDevice) {
    selectedDevice.addEventListener('gattserverdisconnected', handleWebDisconnect);
    webDisconnectListenerDevice = selectedDevice;
  }

  try {
    webBatteryCharacteristic = await service.getCharacteristic(BATTERY_CHARACTERISTIC_UUID);
    if (webBatteryCharacteristic.value) applyWebBatteryValue(webBatteryCharacteristic.value);
    try {
      applyWebBatteryValue(await webBatteryCharacteristic.readValue());
    } catch {
      // Some firmware versions expose battery notifications without reads.
    }
    try {
      await webBatteryCharacteristic.startNotifications();
      webBatteryCharacteristic.addEventListener('characteristicvaluechanged', (event) => {
        const characteristic = event.target as WebBluetoothCharacteristic | null;
        applyWebBatteryValue(characteristic?.value ?? null);
      });
    } catch {
      // Battery reporting is optional for command control.
    }
  } catch {
    webBatteryCharacteristic = null;
  }

  updateSessionSnapshot();
  emitSessionChange();
  return true;
}

function getBleManager(): BleManagerType {
  if (bleManager) {
    return bleManager;
  }

  const ble = getBleRuntime();

  try {
    bleManager = new ble.BleManager();
    return bleManager;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';

    if (message.includes('createClient')) {
      throw new Error(
        'Bluetooth native support is missing. Use a development build, not Expo Go, and rebuild the app with npx expo run:android.'
      );
    }

    throw new Error(
      'Bluetooth could not start on this build. Rebuild the native app and try again.'
    );
  }
}

function getAdvertisedName(device: Device): string | null {
  const name = device.localName?.trim() || device.name?.trim();
  return name ? name : null;
}

function getLocalName(device: Device): string | null {
  const localName = device.localName?.trim();
  return localName ? localName : null;
}

function getDeviceName(device: Device): string | null {
  const name = device.name?.trim();
  return name ? name : null;
}

function hasExactTargetName(device: Device): boolean {
  return (
    getLocalName(device) === TARGET_BLE_DEVICE_NAME || getDeviceName(device) === TARGET_BLE_DEVICE_NAME
  );
}

function normalizeUuid(uuid: string): string {
  return uuid.toLowerCase();
}

function getScanMatchRank(device: Device): number {
  if (verifiedDeviceIds.has(device.id) || device.id === lastKnownDeviceId) {
    return 4;
  }

  if (getLocalName(device) === TARGET_BLE_DEVICE_NAME) {
    return 3;
  }

  if (getDeviceName(device) === TARGET_BLE_DEVICE_NAME) {
    return 2;
  }

  return 0;
}

function toBallDevice(device: Device): BallDevice {
  return {
    id: device.id,
    name: getAdvertisedName(device) ?? TARGET_BLE_DEVICE_NAME,
    localName: device.localName,
    rssi: device.rssi,
  };
}

function sortBySignalStrength(devices: BallDevice[]): BallDevice[] {
  return [...devices].sort((left, right) => {
    const leftRssi = left.rssi ?? -999;
    const rightRssi = right.rssi ?? -999;

    return rightRssi - leftRssi;
  });
}

function toCachedBallDevice(deviceId: string): BallDevice {
  return {
    id: deviceId,
    name: TARGET_BLE_DEVICE_NAME,
    localName: TARGET_BLE_DEVICE_NAME,
    rssi: null,
  };
}

async function resolveCommandTarget(device: Device): Promise<{
  characteristic: Characteristic;
  refreshedDevice: Device;
  service: Service;
}> {
  const refreshedDevice = await device.discoverAllServicesAndCharacteristics();
  const services = await refreshedDevice.services();
  const service = services.find(
    (candidate) => normalizeUuid(candidate.uuid) === normalizeUuid(COMMAND_SERVICE_UUID)
  );

  if (!service) {
    const availableServices = services.map((candidate) => candidate.uuid).join(', ') || 'none';
    throw new Error(
      `Command service not found on device. Expected ${COMMAND_SERVICE_UUID}. Found: ${availableServices}.`
    );
  }

  const characteristics = await service.characteristics();
  const characteristic = characteristics.find(
    (candidate) => normalizeUuid(candidate.uuid) === normalizeUuid(COMMAND_CHARACTERISTIC_UUID)
  );

  if (!characteristic) {
    const availableCharacteristics =
      characteristics.map((candidate) => candidate.uuid).join(', ') || 'none';
    throw new Error(
      `Command characteristic not found on service ${service.uuid}. Expected ${COMMAND_CHARACTERISTIC_UUID}. Found: ${availableCharacteristics}.`
    );
  }

  return {
    characteristic,
    refreshedDevice,
    service,
  };
}

async function resolveCharacteristicByUuid(
  device: Device,
  characteristicUuid: string
): Promise<{
  characteristic: Characteristic;
  refreshedDevice: Device;
  service: Service;
} | null> {
  const refreshedDevice = await device.discoverAllServicesAndCharacteristics();
  const services = await refreshedDevice.services();

  for (const service of services) {
    const characteristics = await service.characteristics();
    const characteristic = characteristics.find(
      (candidate) => normalizeUuid(candidate.uuid) === normalizeUuid(characteristicUuid)
    );

    if (characteristic) {
      return {
        characteristic,
        refreshedDevice,
        service,
      };
    }
  }

  return null;
}

async function startBatteryMonitor(device: Device): Promise<void> {
  clearBatterySubscription();

  const target = await resolveCharacteristicByUuid(device, BATTERY_CHARACTERISTIC_UUID);
  if (!target) {
    setBatteryInfo({ batteryIsCharging: null, batteryLevel: null });
    return;
  }

  const applyCharacteristicValue = (characteristic: Characteristic | null) => {
    const nextBatteryInfo = decodeBatteryInfo(characteristic?.value);

    if (nextBatteryInfo !== null) {
      setBatteryInfo(nextBatteryInfo);
    }
  };

  if (target.characteristic.isReadable) {
    try {
      const readCharacteristic = await target.characteristic.read();
      applyCharacteristicValue(readCharacteristic);
    } catch {
      // Some test characteristics may only notify.
    }

    let batteryReadInProgress = false;
    batteryPollInterval = setInterval(() => {
      if (batteryReadInProgress || connectedDevice?.id !== target.refreshedDevice.id) {
        return;
      }

      batteryReadInProgress = true;
      void target.refreshedDevice
        .readCharacteristicForService(target.service.uuid, target.characteristic.uuid)
        .then(applyCharacteristicValue)
        .catch(() => {
          // Notification support differs between ESP32 builds, so polling failures are ignored.
        })
        .finally(() => {
          batteryReadInProgress = false;
        });
    }, BATTERY_POLL_INTERVAL_MS);
  }

  if (target.characteristic.isNotifiable || target.characteristic.isIndicatable) {
    batterySubscription = target.refreshedDevice.monitorCharacteristicForService(
      target.service.uuid,
      target.characteristic.uuid,
      (error, characteristic) => {
        if (error) {
          return;
        }

        applyCharacteristicValue(characteristic ?? null);
      }
    );
  }
}

export function getBluetoothSessionSnapshot(): BluetoothSessionSnapshot {
  return sessionSnapshot;
}

export function subscribeToBluetoothSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

async function requestBluetoothPermissions(): Promise<void> {
  if (Platform.OS === 'web') {
    getWebBluetooth();
    return;
  }

  getBleRuntime();

  if (Platform.OS !== 'android') {
    return;
  }

  const androidVersion =
    typeof Platform.Version === 'string' ? Number.parseInt(Platform.Version, 10) : Platform.Version;

  const permissions =
    androidVersion >= 31
      ? [
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
          PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        ]
      : [PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];

  const result = await PermissionsAndroid.requestMultiple(permissions);
  const allGranted = permissions.every(
    (permission) => result[permission] === PermissionsAndroid.RESULTS.GRANTED
  );

  if (!allGranted) {
    throw new Error('Bluetooth permissions were denied.');
  }
}

async function ensureBluetoothReady(): Promise<void> {
  if (Platform.OS === 'web') return;

  const ble = getBleRuntime();
  const manager = getBleManager();
  const currentState = await manager.state();

  if (currentState === ble.State.PoweredOn) {
    return;
  }

  if (currentState === ble.State.PoweredOff) {
    throw new Error('Bluetooth is turned off. Turn it on and scan again.');
  }

  await new Promise<void>((resolve, reject) => {
    let subscription: Subscription | null = null;

    const timeoutId = setTimeout(() => {
      subscription?.remove();
      reject(new Error('Bluetooth is off. Turn it on and try again.'));
    }, 10000);

    subscription = manager.onStateChange((nextState) => {
      if (nextState === ble.State.PoweredOn) {
        clearTimeout(timeoutId);
        subscription?.remove();
        resolve();
        return;
      }

      if (nextState === ble.State.Unsupported) {
        clearTimeout(timeoutId);
        subscription?.remove();
        reject(new Error('This device does not support Bluetooth Low Energy.'));
        return;
      }

      if (nextState === ble.State.Unauthorized) {
        clearTimeout(timeoutId);
        subscription?.remove();
        reject(new Error('Bluetooth access is not authorized on this device.'));
      }
    }, true);
  });
}

async function waitForDeviceDisconnected(deviceId: string): Promise<void> {
  const deadline = Date.now() + DISCONNECT_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const stillConnected = await getBleManager().isDeviceConnected(deviceId);

    if (!stillConnected) {
      return;
    }

    await delay(250);
  }

  throw new Error(
    'Bluetooth disconnect did not complete. The ESP32 may still be connected, so it will not advertise again yet.'
  );
}

async function forceDisconnectIfLingering(deviceId: string): Promise<void> {
  const manager = getBleManager();
  const isStillConnected = await manager.isDeviceConnected(deviceId);

  if (!isStillConnected) {
    return;
  }

  await manager.cancelDeviceConnection(deviceId);
  await waitForDeviceDisconnected(deviceId);
  lastDisconnectAt = Date.now();
}

async function connectFresh(deviceId: string): Promise<Device> {
  return getBleManager().connectToDevice(deviceId, {
    timeout: 10000,
    requestMTU: 512,
  });
}

export async function stopScanning(): Promise<void> {
  if (!bleManager) {
    return;
  }

  try {
    await bleManager.stopDeviceScan();
  } catch {
    // Ignore stop errors when no scan is active.
  }
}

export async function scanForVisioballs(): Promise<BallDevice[]> {
  if (Platform.OS === 'web') {
    webDevice = await getWebBluetooth().requestDevice({
      filters: [{ name: TARGET_BLE_DEVICE_NAME }],
      optionalServices: [COMMAND_SERVICE_UUID],
    });
    return [{
      id: webDevice.id,
      name: webDevice.name ?? TARGET_BLE_DEVICE_NAME,
      localName: webDevice.name,
      rssi: null,
    }];
  }

  await requestBluetoothPermissions();
  await ensureBluetoothReady();

  if (lastKnownDeviceId) {
    try {
      await forceDisconnectIfLingering(lastKnownDeviceId);
    } catch {
      // Keep scanning and fall back to the cached device entry below.
    }
  }

  const timeSinceDisconnect = Date.now() - lastDisconnectAt;
  if (lastDisconnectAt > 0 && timeSinceDisconnect < ADVERTISING_RECOVERY_MS) {
    await delay(ADVERTISING_RECOVERY_MS - timeSinceDisconnect);
  }

  const ble = getBleRuntime();
  const manager = getBleManager();
  const candidates = new Map<string, ScanCandidate>();

  return new Promise<BallDevice[]>((resolve, reject) => {
    let settled = false;

    const finish = async (error?: unknown) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timeoutId);
      await stopScanning();

      if (error) {
        reject(error);
        return;
      }

      const rankedCandidates = [...candidates.values()];
      const highestRank = rankedCandidates.reduce(
        (bestRank, candidate) => Math.max(bestRank, candidate.rank),
        0
      );
      const visibleDevices = rankedCandidates
        .filter((candidate) => candidate.rank === highestRank)
        .map((candidate) => candidate.device);

      if (
        visibleDevices.length === 0 &&
        lastKnownDeviceId &&
        verifiedDeviceIds.has(lastKnownDeviceId)
      ) {
        resolve([toCachedBallDevice(lastKnownDeviceId)]);
        return;
      }

      resolve(sortBySignalStrength(visibleDevices));
    };

    const timeoutId = setTimeout(() => {
      void finish();
    }, SCAN_DURATION_MS);

    manager
      .startDeviceScan(
        null,
        {
          allowDuplicates: false,
          scanMode: Platform.OS === 'android' ? ble.ScanMode.LowLatency : undefined,
        },
        (error, scannedDevice) => {
          if (error) {
            void finish(new Error(error.reason ?? 'Bluetooth scan failed.'));
            return;
          }

          if (!scannedDevice) {
            return;
          }

          const rank = getScanMatchRank(scannedDevice);

          if (rank === 0) {
            return;
          }

          candidates.set(scannedDevice.id, {
            device: toBallDevice(scannedDevice),
            rank,
          });
        }
      )
      .catch((error) => {
        void finish(error);
      });
  });
}

export async function connectToBall(device: BallDevice): Promise<boolean> {
  if (Platform.OS === 'web') return connectToWebBall(device);

  await requestBluetoothPermissions();
  await ensureBluetoothReady();
  await stopScanning();

  const manager = getBleManager();
  const currentConnectedDevice = connectedDevice;
  const isCurrentDevice = currentConnectedDevice?.id === device.id;
  if (isCurrentDevice) {
    void startBatteryMonitor(currentConnectedDevice).catch(() => {});
    return true;
  }

  if (connectedDevice && connectedDevice.id !== device.id) {
    await disconnectFromBall();
  }

  let nextConnectedDevice: Device;

  try {
    const isConnected = await manager.isDeviceConnected(device.id);

    if (isConnected) {
      await forceDisconnectIfLingering(device.id);
      await delay(ADVERTISING_RECOVERY_MS);
    }

    nextConnectedDevice = await connectFresh(device.id);
  } catch (error) {
    if (!isOperationCancelledError(error)) {
      throw error;
    }

    await forceDisconnectIfLingering(device.id).catch(() => {});
    await delay(ADVERTISING_RECOVERY_MS);
    nextConnectedDevice = await connectFresh(device.id);
  }

  const { refreshedDevice } = await resolveCommandTarget(nextConnectedDevice);

  if (!hasExactTargetName(refreshedDevice) && device.name !== TARGET_BLE_DEVICE_NAME) {
    throw new Error(
      `Connected device name does not match ${TARGET_BLE_DEVICE_NAME}. Found ${getAdvertisedName(refreshedDevice) ?? device.name}.`
    );
  }

  verifiedDeviceIds.add(refreshedDevice.id);
  lastKnownDeviceId = refreshedDevice.id;
  setConnectedDevice(refreshedDevice);
  void startBatteryMonitor(refreshedDevice).catch(() => {});
  return true;
}

export async function disconnectFromBall(): Promise<void> {
  if (Platform.OS === 'web') {
    webDevice?.gatt?.disconnect();
    handleWebDisconnect();
    return;
  }

  if (!connectedDevice) {
    return;
  }

  const deviceToDisconnect = connectedDevice;

  await getBleManager().cancelDeviceConnection(deviceToDisconnect.id);
  await waitForDeviceDisconnected(deviceToDisconnect.id);
  setConnectedDevice(null);
  lastDisconnectAt = Date.now();
  await delay(ADVERTISING_RECOVERY_MS);
}

export async function clearRememberedBallDevice(): Promise<void> {
  lastKnownDeviceId = null;
  verifiedDeviceIds.clear();
  await AsyncStorage.removeItem(STORAGE_KEYS.LAST_DEVICE_ID);
}

export async function sendCommandToBall(command: string): Promise<void> {
  validateCommand(command);
  await writeCommandToBall(command);
}

export async function sendLightConfiguration(color: { r: number; g: number; b: number }, intensity: number): Promise<void> {
  const values = [color.r, color.g, color.b, intensity];
  if (values.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new Error('RGB and intensity must be integers between 0 and 255.');
  }
  await writeCommandToBall(JSON.stringify({
    configuration: { light: { type: 'static', status: true, color: { r: color.r, g: color.g, b: color.b }, intensity } },
  }));
}

export async function setBallLightEnabled(enabled: boolean): Promise<void> {
  await writeCommandToBall(JSON.stringify({ configuration: { light: { status: enabled } } }));
}

export async function setBallLightIntensity(intensity: number): Promise<void> {
  if (!Number.isInteger(intensity) || intensity < 0 || intensity > 255) {
    throw new Error('Light intensity must be an integer between 0 and 255.');
  }
  await writeCommandToBall(JSON.stringify({ configuration: { light: { intensity } } }));
}

function writeCommandToBall(command: string): Promise<void> {
  const generation = connectionGeneration;
  const isConfiguration = command.startsWith('{');
  const result = commandWriteQueue.then(() => writeCommand(command, generation, isConfiguration));
  commandWriteQueue = result.catch(async () => {
    // The firmware discards an unfinished configuration after five seconds.
    if (isConfiguration && generation === connectionGeneration) {
      await delay(CONFIGURATION_TIMEOUT_MS);
    }
  });
  return result;
}

async function writeCommand(command: string, generation: number, isConfiguration: boolean): Promise<void> {
  const ensureSameConnection = () => {
    if (generation !== connectionGeneration) {
      throw new Error('The ball connection changed before the command was sent.');
    }
  };
  ensureSameConnection();

  if (Platform.OS === 'web') {
    if (!webCommandCharacteristic) throw new Error('No ball is connected.');
    const characteristic = webCommandCharacteristic;
    const payload = new TextEncoder().encode(command);
    const chunkSize = isConfiguration ? CONFIGURATION_CHUNK_BYTES : payload.length;
    for (let offset = 0; offset < payload.length; offset += chunkSize) {
      ensureSameConnection();
      const chunk = payload.slice(offset, offset + chunkSize);
      if (characteristic.writeValueWithResponse) {
        await characteristic.writeValueWithResponse(chunk);
      } else if (characteristic.writeValue) {
        await characteristic.writeValue(chunk);
      } else {
        throw new Error('The browser cannot write to the Visioball characteristic.');
      }
    }
    return;
  }

  await requestBluetoothPermissions();
  await ensureBluetoothReady();

  if (!connectedDevice) {
    throw new Error('No ball is connected.');
  }

  if (!COMMAND_SERVICE_UUID || !COMMAND_CHARACTERISTIC_UUID) {
    throw new Error(
      'Command UUIDs are not configured. Set COMMAND_SERVICE_UUID and COMMAND_CHARACTERISTIC_UUID in bluetoothService.ts.'
    );
  }

  const { characteristic, refreshedDevice } = await resolveCommandTarget(connectedDevice);
  ensureSameConnection();
  refreshConnectedDevice(refreshedDevice);
  if (isConfiguration) {
    if (!characteristic.isWritableWithResponse && characteristic.isWritableWithoutResponse) {
      throw new Error('The ball does not support reliable configuration writes.');
    }
    for (let offset = 0; offset < command.length; offset += CONFIGURATION_CHUNK_BYTES) {
      ensureSameConnection();
      const chunk = encodeCommandPayload(command.slice(offset, offset + CONFIGURATION_CHUNK_BYTES));
      if (characteristic.isWritableWithResponse) {
        await characteristic.writeWithResponse(chunk);
      } else {
        await refreshedDevice.writeCharacteristicWithResponseForService(
          COMMAND_SERVICE_UUID, COMMAND_CHARACTERISTIC_UUID, chunk
        );
      }
    }
    return;
  }
  const payload = encodeCommandPayload(command);

  if (characteristic.isWritableWithResponse) {
    await characteristic.writeWithResponse(payload);
    return;
  }

  if (characteristic.isWritableWithoutResponse) {
    await characteristic.writeWithoutResponse(payload);
    return;
  }

  // Some BLE stacks report write flags unreliably, so try the service-based calls as a fallback.
  try {
    await refreshedDevice.writeCharacteristicWithResponseForService(
      COMMAND_SERVICE_UUID,
      COMMAND_CHARACTERISTIC_UUID,
      payload
    );
    return;
  } catch {
    await refreshedDevice.writeCharacteristicWithoutResponseForService(
      COMMAND_SERVICE_UUID,
      COMMAND_CHARACTERISTIC_UUID,
      payload
    );
  }
}

async function loadPersistedDeviceId(): Promise<void> {
  if (lastKnownDeviceId !== null) return;
  const saved = await AsyncStorage.getItem(STORAGE_KEYS.LAST_DEVICE_ID);
  if (saved) lastKnownDeviceId = saved;
}

export async function tryAutoReconnect(): Promise<boolean> {
  if (Platform.OS === 'web') return false;

  await loadPersistedDeviceId();
  if (!lastKnownDeviceId) return false;
  try {
    await requestBluetoothPermissions();
    await ensureBluetoothReady();
    return await connectToBall({ id: lastKnownDeviceId, name: TARGET_BLE_DEVICE_NAME });
  } catch {
    return false;
  }
}
