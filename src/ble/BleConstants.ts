/**
 * BleConstants.ts  (src/ble/BleConstants.ts)
 *
 * Alle vaste waarden van de ESP32-bal op één plek.
 */

export const ESP32_DEVICE_NAME = 'ESP32-S3-TEST';

export const SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const DATA_CHARACTERISTIC_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8'; // notify (bal -> app)
export const COMMAND_CHARACTERISTIC_UUID = '1c95d5e3-d8f7-413a-bf3d-7a2e5d7be87e'; // write (app -> bal)
export const GAME_CHARACTERISTIC_UUID = '6d2f3a10-8b5e-4c1a-9f47-2e8d5a7c1b93'; // write (game data, app -> bal)

/** MTU die we aan de ESP32 vragen (Android). iOS regelt dit zelf. */
export const REQUESTED_MTU = 185;
/** BLE-standaard als er niet onderhandeld is. */
export const DEFAULT_MTU = 23;
/** ATT-header die van elk BLE-bericht af gaat. */
export const ATT_OVERHEAD = 3;

export const SCAN_TIMEOUT_MS = 10_000;
