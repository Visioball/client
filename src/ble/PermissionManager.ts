/**
 * PermissionManager.ts  (src/ble/PermissionManager.ts)
 *
 * Vraagt de Bluetooth-permissies aan die Android nodig heeft.
 * Op iOS regelt het systeem dit zelf (via Info.plist), dus daar altijd true.
 */

import { PermissionsAndroid, Platform } from 'react-native';

export class PermissionManager {
  async requestBlePermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;

    // Android 12 (API 31) en hoger: aparte SCAN/CONNECT-permissies
    if (Number(Platform.Version) >= 31) {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);
      return Object.values(granted).every(
        (result) => result === PermissionsAndroid.RESULTS.GRANTED
      );
    }

    // Android 11 en lager: locatie is nodig om te mogen scannen
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  }
}
