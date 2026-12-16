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
import {
  BLE_AUDIO_CATALOG_UUID, BLE_BATTERY_UUID, BLE_COMMAND_UUID, BLE_OTA_STATUS_UUID, BLE_SERVICE_UUID, BLE_STATUS_UUID,
  AudioMode, decodeAudioCatalog, decodeDeviceStatus, DeviceStatus,
} from './communicationProtocol';

const SCAN_DURATION_MS = 8000;
const DISCONNECT_TIMEOUT_MS = 5000;
const ADVERTISING_RECOVERY_MS = 1500;
const BATTERY_POLL_INTERVAL_MS = 1500;
const CONFIGURATION_CHUNK_BYTES = 20;
const CONFIGURATION_TIMEOUT_MS = 5100;
const RECONNECT_DELAY_MS = 5000;
export const TARGET_BLE_DEVICE_NAME = 'Visioball';
export const COMMAND_SERVICE_UUID = BLE_SERVICE_UUID;
export const COMMAND_CHARACTERISTIC_UUID = BLE_COMMAND_UUID;
export const BATTERY_CHARACTERISTIC_UUID = BLE_BATTERY_UUID;

const ALLOWED_COMMANDS = new Set([
  'ON', 'OFF', 'PLAY', 'PAUSE', 'PING', 'PING_STOP',
]);
const ALLOWED_PATTERNS = [
  /^MODE:([0-9]|1[0-9]|2[0-4])$/,
  /^VOL:(100|[0-9]{1,2})$/,
  /^FREQ:\d+(\.\d+)?$/,
];

function validateCommand(command: string): void {
  if (ALLOWED_COMMANDS.has(command)) return;
  if (ALLOWED_PATTERNS.some(p => p.test(command))) return;
  throw new Error(`Command "${command}" is not permitted. Allowed: MODE:0-24, ON, OFF, PLAY, PAUSE, PING, PING_STOP, VOL:<0-100>, FREQ:<hz>`);
}
type BleRuntime = typeof import('react-native-ble-plx');
export type BluetoothSessionSnapshot = {
  batteryIsCharging: boolean | null;
  batteryLevel: number | null;
  connectedDevice: BallDevice | null;
  isConnected: boolean;
  canSendCommands: boolean;
  deviceStatus: DeviceStatus | null;
  deviceStatusError: string | null;
  audioModes: AudioMode[];
  audioCatalogError: string | null;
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
  removeEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void;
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
let nativeCommandCharacteristic: Characteristic | null = null;
let nativeOtaCharacteristic: Characteristic | null = null;
let webDevice: WebBluetoothDevice | null = null;
let webConnectedDevice: BallDevice | null = null;
let webCommandCharacteristic: WebBluetoothCharacteristic | null = null;
let webStatusCharacteristic: WebBluetoothCharacteristic | null = null;
let webOtaCharacteristic: WebBluetoothCharacteristic | null = null;
let webStatusListener: ((event: Event) => void) | null = null;
let webDisconnectListenerDevice: WebBluetoothDevice | null = null;
let lastKnownDeviceId: string | null = null;
let lastDisconnectAt = 0;
let connectionGeneration = 0;
let reconnectGeneration = 0;
let reconnectTargetId: string | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt: Promise<void> | null = null;
let manualDisconnecting = false;
let commandWriteQueue: Promise<void> = Promise.resolve();
let audioSelectionQueue: Promise<void> = Promise.resolve();
const verifiedDeviceIds = new Set<string>();
let disconnectSubscription: Subscription | null = null;
let batterySubscription: Subscription | null = null;
let statusSubscription: Subscription | null = null;
let batteryPollInterval: ReturnType<typeof setInterval> | null = null;
const sessionListeners = new Set<() => void>();
let sessionSnapshot: BluetoothSessionSnapshot = {
  batteryIsCharging: null,
  batteryLevel: null,
  connectedDevice: null,
  isConnected: false,
  canSendCommands: Boolean(COMMAND_SERVICE_UUID && COMMAND_CHARACTERISTIC_UUID),
  deviceStatus: null,
  deviceStatusError: null,
  audioModes: [],
  audioCatalogError: null,
};

function applyAudioCatalog(bytes: Uint8Array, generation: number) {
  if (generation !== connectionGeneration) return;
  try {
    sessionSnapshot = { ...sessionSnapshot, audioModes: decodeAudioCatalog(bytes), audioCatalogError: null };
    emitSessionChange();
  } catch (error) {
    failAudioCatalog(error, generation);
  }
}

function failAudioCatalog(error: unknown, generation: number) {
  if (generation !== connectionGeneration) return;
  const message = error instanceof Error ? error.message : 'Audio catalog unavailable.';
  console.warn('[BLE] Audio catalog:', message);
  sessionSnapshot = { ...sessionSnapshot, audioModes: [], audioCatalogError: message };
  emitSessionChange();
}

function updateSessionSnapshot() {
  sessionSnapshot = {
    ...sessionSnapshot,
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

function stopAutoReconnect() {
  reconnectGeneration += 1;
  reconnectTargetId = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function startAutoReconnect(device: BallDevice) {
  if (manualDisconnecting || reconnectTargetId === device.id) return;
  stopAutoReconnect();
  reconnectTargetId = device.id;
  const generation = reconnectGeneration;
  const attempt = () => {
    reconnectTimer = null;
    if (generation !== reconnectGeneration || sessionSnapshot.isConnected) return;
    reconnectAttempt = (async () => {
      try {
        await connectToBallInternal(device, generation);
      } catch (error) {
        console.warn('[BLE] Reconnect attempt failed:', error);
      }
    })().finally(() => {
      reconnectAttempt = null;
      if (generation === reconnectGeneration && !sessionSnapshot.isConnected) {
        reconnectTimer = setTimeout(attempt, RECONNECT_DELAY_MS);
      }
    });
  };
  reconnectTimer = setTimeout(attempt, ADVERTISING_RECOVERY_MS);
}

function applyDeviceStatus(bytes: Uint8Array, generation: number) {
  if (generation !== connectionGeneration) return;
  try {
    const status = decodeDeviceStatus(bytes);
    sessionSnapshot = {
      ...sessionSnapshot,
      deviceStatus: status,
      deviceStatusError: null,
      batteryLevel: status.batteryLevel,
      batteryIsCharging: status.batteryIsCharging,
    };
    emitSessionChange();
  } catch (error) {
    failDeviceStatus(error, generation);
  }
}

function failDeviceStatus(error: unknown, generation: number) {
  if (generation !== connectionGeneration) return;
  const message = error instanceof Error ? error.message : 'Device status unavailable.';
  console.warn('[BLE] Device status:', message);
  sessionSnapshot = { ...sessionSnapshot, deviceStatus: null, deviceStatusError: message };
  emitSessionChange();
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
  nativeCommandCharacteristic = null;
  nativeOtaCharacteristic = null;

  if (nextDevice && hasExactTargetName(nextDevice)) {
    lastKnownDeviceId = nextDevice.id;
    void AsyncStorage.setItem(STORAGE_KEYS.LAST_DEVICE_ID, nextDevice.id);
  }

  updateSessionSnapshot();

  clearDisconnectSubscription();
  clearBatterySubscription();
  statusSubscription?.remove();
  statusSubscription = null;
  sessionSnapshot = { ...sessionSnapshot, deviceStatus: null, deviceStatusError: null,
    audioModes: [], audioCatalogError: null };

  if (!nextDevice) {
    sessionSnapshot = {
      ...sessionSnapshot,
      batteryIsCharging: null,
      batteryLevel: null,
    };
  }

  if (nextDevice) {
    stopAutoReconnect();
    disconnectSubscription = getBleManager().onDeviceDisconnected(nextDevice.id, () => {
      if (connectedDevice !== nextDevice) return;
      const disconnected = toBallDevice(nextDevice);
      setConnectedDevice(null);
      startAutoReconnect(disconnected);
    });
  }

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
  const disconnected = webConnectedDevice;
  connectionGeneration += 1;
  if (webStatusCharacteristic && webStatusListener) {
    webStatusCharacteristic.removeEventListener('characteristicvaluechanged', webStatusListener);
  }
  webStatusCharacteristic = null;
  webOtaCharacteristic = null;
  webStatusListener = null;
  webConnectedDevice = null;
  webCommandCharacteristic = null;
  sessionSnapshot = { ...sessionSnapshot, deviceStatus: null, deviceStatusError: null,
    audioModes: [], audioCatalogError: null };
  setBatteryInfo({ batteryIsCharging: null, batteryLevel: null });
  updateSessionSnapshot();
  emitSessionChange();
  if (disconnected) startAutoReconnect(disconnected);
}

async function connectToWebBall(device: BallDevice, reconnectToken?: number): Promise<boolean> {
  const selectedDevice = webDevice;
  if (!selectedDevice || selectedDevice.id !== device.id || !selectedDevice.gatt) {
    throw new Error('Select the Visioball again before connecting.');
  }

  if (selectedDevice.gatt.connected && webConnectedDevice?.id === device.id) return true;

  const server = await selectedDevice.gatt.connect();
  if (reconnectToken !== undefined && reconnectToken !== reconnectGeneration) {
    selectedDevice.gatt.disconnect();
    return false;
  }
  let service: Awaited<ReturnType<typeof server.getPrimaryService>>;
  try {
    service = await server.getPrimaryService(COMMAND_SERVICE_UUID);
    webCommandCharacteristic = await service.getCharacteristic(COMMAND_CHARACTERISTIC_UUID);
  } catch (error) {
    selectedDevice.gatt.disconnect();
    throw error;
  }
  if (reconnectToken !== undefined && reconnectToken !== reconnectGeneration) {
    selectedDevice.gatt.disconnect();
    return false;
  }
  connectionGeneration += 1;
  const generation = connectionGeneration;
  webConnectedDevice = {
    id: selectedDevice.id,
    name: selectedDevice.name ?? TARGET_BLE_DEVICE_NAME,
    localName: selectedDevice.name,
    rssi: null,
  };
  stopAutoReconnect();
  updateSessionSnapshot();
  emitSessionChange();

  if (webDisconnectListenerDevice !== selectedDevice) {
    selectedDevice.addEventListener('gattserverdisconnected', handleWebDisconnect);
    webDisconnectListenerDevice = selectedDevice;
  }

  try {
    const batteryCharacteristic = await service.getCharacteristic(BATTERY_CHARACTERISTIC_UUID);
    if (generation !== connectionGeneration) return false;
    if (batteryCharacteristic.value) applyWebBatteryValue(batteryCharacteristic.value);
    try {
      const value = await batteryCharacteristic.readValue();
      if (generation === connectionGeneration) applyWebBatteryValue(value);
    } catch {
      // Some firmware versions expose battery notifications without reads.
    }
    try {
      await batteryCharacteristic.startNotifications();
      batteryCharacteristic.addEventListener('characteristicvaluechanged', (event) => {
        const characteristic = event.target as WebBluetoothCharacteristic | null;
        if (generation === connectionGeneration) applyWebBatteryValue(characteristic?.value ?? null);
      });
    } catch {
      // Battery reporting is optional for command control.
    }
  } catch {
    // Battery reporting is optional for command control.
  }

  if (generation !== connectionGeneration) return false;
  try {
    const characteristic = await service.getCharacteristic(BLE_STATUS_UUID);
    if (generation !== connectionGeneration) return false;
    webStatusCharacteristic = characteristic;
    let notificationCount = 0;
    webStatusListener = (event) => {
      notificationCount += 1;
      const value = (event.target as WebBluetoothCharacteristic | null)?.value;
      if (value) applyDeviceStatus(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), generation);
    };
    characteristic.addEventListener('characteristicvaluechanged', webStatusListener);
    await characteristic.startNotifications();
    const countBeforeRead = notificationCount;
    const value = await characteristic.readValue();
    if (countBeforeRead === notificationCount) {
      applyDeviceStatus(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), generation);
    }
  } catch (error) {
    failDeviceStatus(error, generation);
  }

  if (generation !== connectionGeneration) return false;
  try {
    const characteristic = await service.getCharacteristic(BLE_AUDIO_CATALOG_UUID);
    const value = await characteristic.readValue();
    applyAudioCatalog(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), generation);
  } catch (error) {
    failAudioCatalog(error, generation);
  }
  if (generation !== connectionGeneration) return false;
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

async function startDeviceStatusMonitor(device: Device, generation: number): Promise<void> {
  try {
    const target = await resolveCharacteristicByUuid(device, BLE_STATUS_UUID);
    if (generation !== connectionGeneration) return;
    if (!target || !target.characteristic.isReadable || !target.characteristic.isNotifiable) {
      throw new Error('Device status is unavailable; update the ball firmware.');
    }
    let notificationCount = 0;
    statusSubscription = target.refreshedDevice.monitorCharacteristicForService(
      target.service.uuid, target.characteristic.uuid, (error, characteristic) => {
        if (error) {
          failDeviceStatus(error, generation);
          return;
        }
        notificationCount += 1;
        if (characteristic?.value) applyDeviceStatus(base64ToBytes(characteristic.value), generation);
      }
    );
    const countBeforeRead = notificationCount;
    const initial = await target.characteristic.read();
    if (countBeforeRead === notificationCount) {
      if (!initial.value) throw new Error('Device status read returned no data.');
      applyDeviceStatus(base64ToBytes(initial.value), generation);
    }
  } catch (error) {
    failDeviceStatus(error, generation);
  }
}

async function readAudioCatalog(device: Device, generation: number): Promise<void> {
  try {
    const target = await resolveCharacteristicByUuid(device, BLE_AUDIO_CATALOG_UUID);
    if (generation !== connectionGeneration) return;
    if (!target?.characteristic.isReadable) {
      throw new Error('Audio catalog unavailable; update the ball firmware.');
    }
    const value = await target.characteristic.read();
    if (!value.value) throw new Error('Empty Visioball audio catalog.');
    applyAudioCatalog(base64ToBytes(value.value), generation);
  } catch (error) {
    failAudioCatalog(error, generation);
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

export function waitForDeviceStatus(
  predicate: (status: DeviceStatus) => boolean, signal?: AbortSignal, timeoutMs = 3000
): Promise<void> {
  const generation = connectionGeneration;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('The ball did not confirm the requested status.')), timeoutMs);
    const unsubscribe = subscribeToBluetoothSession(check);
    function finish(error?: Error) {
      clearTimeout(timeout);
      unsubscribe();
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function abort() {
      finish(new Error('Status confirmation cancelled.'));
    }
    function check() {
      if (generation !== connectionGeneration) {
        finish(new Error('The ball connection changed.'));
      } else if (sessionSnapshot.deviceStatusError) {
        finish(new Error(sessionSnapshot.deviceStatusError));
      } else if (sessionSnapshot.deviceStatus && predicate(sessionSnapshot.deviceStatus)) {
        finish();
      }
    }
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else check();
  });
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

export async function scanForVisioballs(onDevicesFound?: (devices: BallDevice[]) => void): Promise<BallDevice[]> {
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

    const visibleCandidates = () => {
      const rankedCandidates = [...candidates.values()];
      const highestRank = rankedCandidates.reduce(
        (bestRank, candidate) => Math.max(bestRank, candidate.rank), 0
      );
      return sortBySignalStrength(rankedCandidates
        .filter((candidate) => candidate.rank === highestRank)
        .map((candidate) => candidate.device));
    };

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

      const visibleDevices = visibleCandidates();

      if (
        visibleDevices.length === 0 &&
        lastKnownDeviceId &&
        verifiedDeviceIds.has(lastKnownDeviceId)
      ) {
        resolve([toCachedBallDevice(lastKnownDeviceId)]);
        return;
      }

      resolve(visibleDevices);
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
          onDevicesFound?.(visibleCandidates());
        }
      )
      .catch((error) => {
        void finish(error);
      });
  });
}

export async function connectToBall(device: BallDevice): Promise<boolean> {
  stopAutoReconnect();
  if (reconnectAttempt) await reconnectAttempt;
  return connectToBallInternal(device);
}

async function connectToBallInternal(device: BallDevice, reconnectToken?: number): Promise<boolean> {
  if (Platform.OS === 'web') return connectToWebBall(device, reconnectToken);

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

  let target: Awaited<ReturnType<typeof resolveCommandTarget>>;
  try {
    target = await resolveCommandTarget(nextConnectedDevice);
    if (!hasExactTargetName(target.refreshedDevice) && device.name !== TARGET_BLE_DEVICE_NAME) {
      throw new Error(
        `Connected device name does not match ${TARGET_BLE_DEVICE_NAME}. Found ${getAdvertisedName(target.refreshedDevice) ?? device.name}.`
      );
    }
  } catch (error) {
    try {
      await manager.cancelDeviceConnection(device.id);
    } catch (disconnectError) {
      console.warn('[BLE] Could not close incomplete connection:', disconnectError);
    }
    throw error;
  }

  if (reconnectToken !== undefined && reconnectToken !== reconnectGeneration) {
    await manager.cancelDeviceConnection(device.id);
    return false;
  }
  const { refreshedDevice, characteristic } = target;
  verifiedDeviceIds.add(refreshedDevice.id);
  lastKnownDeviceId = refreshedDevice.id;
  setConnectedDevice(refreshedDevice);
  nativeCommandCharacteristic = characteristic;
  void startBatteryMonitor(refreshedDevice).catch(() => {});
  void startDeviceStatusMonitor(refreshedDevice, connectionGeneration);
  void readAudioCatalog(refreshedDevice, connectionGeneration);
  return true;
}

export async function disconnectFromBall(): Promise<void> {
  stopAutoReconnect();
  manualDisconnecting = true;
  const previousDevice = sessionSnapshot.connectedDevice;
  let commandSent = false;
  try {
    if (reconnectAttempt) await reconnectAttempt;
    if (Platform.OS === 'web') {
      if (webConnectedDevice) {
        await writeCommandToBall('DISCONNECT');
        commandSent = true;
        webDevice?.gatt?.disconnect();
        handleWebDisconnect();
      }
    } else if (connectedDevice) {
      const deviceToDisconnect = connectedDevice;
      await writeCommandToBall('DISCONNECT');
      commandSent = true;
      await getBleManager().cancelDeviceConnection(deviceToDisconnect.id);
      await waitForDeviceDisconnected(deviceToDisconnect.id);
      setConnectedDevice(null);
      lastDisconnectAt = Date.now();
      await delay(ADVERTISING_RECOVERY_MS);
    }
    await clearRememberedBallDevice();
  } catch (error) {
    if (commandSent && sessionSnapshot.isConnected) {
      try {
        await writeCommandToBall('CANCEL_DISCONNECT');
      } catch (cancelError) {
        console.warn('[BLE] Could not cancel manual disconnect:', cancelError);
      }
    } else if (!commandSent && !sessionSnapshot.isConnected && previousDevice) {
      manualDisconnecting = false;
      startAutoReconnect(previousDevice);
    }
    throw error;
  } finally {
    manualDisconnecting = false;
  }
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

export function selectBallAudioMode(modeIndex: number): Promise<void> {
  const generation = connectionGeneration;
  const selection = audioSelectionQueue.then(async () => {
    if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
    const mode = sessionSnapshot.audioModes.find(candidate => candidate.index === modeIndex);
    if (!mode) throw new Error('This audio mode is not available on the connected ball.');
    if (sessionSnapshot.deviceStatus?.audioModeIndex === modeIndex) return;
    await sendCommandToBall(mode.command);
    await waitForDeviceStatus(status => status.audioModeIndex === modeIndex, undefined, 15000);
  });
  audioSelectionQueue = selection.catch(() => {});
  return selection;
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

export async function readBallOtaStatus(): Promise<boolean> {
  const generation = connectionGeneration;
  let bytes: Uint8Array;
  if (Platform.OS === 'web') {
    if (!webDevice?.gatt?.connected || !webConnectedDevice) throw new Error('Ball is not connected.');
    if (!webOtaCharacteristic) {
      const server = await webDevice.gatt.connect();
      const service = await server.getPrimaryService(COMMAND_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(BLE_OTA_STATUS_UUID);
      if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
      webOtaCharacteristic = characteristic;
    }
    const value = await webOtaCharacteristic.readValue();
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  } else {
    if (!connectedDevice) throw new Error('Ball is not connected.');
    if (!nativeOtaCharacteristic) {
      const target = await resolveCharacteristicByUuid(connectedDevice, BLE_OTA_STATUS_UUID);
      if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
      if (!target?.characteristic.isReadable) throw new Error('OTA status unavailable; update the ball firmware.');
      nativeOtaCharacteristic = target.characteristic;
    }
    const value = await nativeOtaCharacteristic.read();
    if (!value.value) throw new Error('OTA status read returned no data.');
    bytes = base64ToBytes(value.value);
  }
  if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
  if (bytes.length !== 1 || (bytes[0] !== 0 && bytes[0] !== 1)) {
    throw new Error('Invalid OTA status.');
  }
  return bytes[0] === 1;
}

export async function setBallOtaEnabled(enabled: boolean): Promise<void> {
  const generation = connectionGeneration;
  await readBallOtaStatus();
  if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
  await writeCommandToBall(JSON.stringify({ configuration: { ota: { enabled } } }));
  const deadline = Date.now() + 5000;
  do {
    await delay(250);
    if (generation !== connectionGeneration) throw new Error('The ball connection changed.');
    if (await readBallOtaStatus() === enabled) return;
  } while (Date.now() < deadline);
  throw new Error('OTA status was not confirmed by the ball.');
}

export type LightEffect = 0 | 1 | 2;

export async function setBallLightEffect(effect: LightEffect): Promise<void> {
  if (effect !== 0 && effect !== 1 && effect !== 2) {
    throw new Error('Invalid light effect.');
  }
  await writeCommandToBall(JSON.stringify({ configuration: { light: { effect } } }));
}

export async function setBallLightColor(color: { r: number; g: number; b: number }): Promise<void> {
  if ([color.r, color.g, color.b].some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    throw new Error('RGB values must be integers between 0 and 255.');
  }
  await writeCommandToBall(JSON.stringify({ configuration: { light: { color } } }));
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
      } else if (command === 'DISCONNECT' || command === 'CANCEL_DISCONNECT' || command === 'PING') {
        throw new Error('The browser does not support a reliable write for this command.');
      } else if (characteristic.writeValue) {
        await characteristic.writeValue(chunk);
      } else {
        throw new Error('The browser cannot write to the Visioball characteristic.');
      }
    }
    return;
  }

  const refreshedDevice = connectedDevice;
  const characteristic = nativeCommandCharacteristic;
  if (!refreshedDevice || !characteristic) {
    throw new Error('No ball is connected.');
  }

  if (!COMMAND_SERVICE_UUID || !COMMAND_CHARACTERISTIC_UUID) {
    throw new Error(
      'Command UUIDs are not configured. Set COMMAND_SERVICE_UUID and COMMAND_CHARACTERISTIC_UUID in bluetoothService.ts.'
    );
  }

  ensureSameConnection();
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

  if (command === 'DISCONNECT' || command === 'CANCEL_DISCONNECT' || command === 'PING') {
    if (characteristic.isWritableWithoutResponse && !characteristic.isWritableWithResponse) {
      throw new Error('The ball does not support a reliable write for this command.');
    }
    await characteristic.writeWithResponse(payload);
    return;
  }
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
