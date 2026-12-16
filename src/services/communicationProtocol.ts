export const BLE_SERVICE_UUID = '4fafc201-1fb5-459e-8fcc-c5c9c331914b';
export const BLE_COMMAND_UUID = 'beb5483e-36e1-4688-b7f5-ea07361b26a8';
export const BLE_BATTERY_UUID = 'a1b2c3d4-1111-2222-3333-abcdefabcdef';
export const BLE_STATUS_UUID = 'a1b2c3d4-1111-2222-3333-abcdefabcdf0';
export const BLE_AUDIO_CATALOG_UUID = 'a1b2c3d4-1111-2222-3333-abcdefabcdf1';
export const BLE_OTA_STATUS_UUID = 'a1b2c3d4-1111-2222-3333-abcdefabcdf2';

export type AudioMode = {
  id: string;
  title: string;
  category: 'SoundFont' | 'WAV DSP' | 'Synth';
  command: string;
  index: number;
};

export function decodeAudioCatalog(bytes: Uint8Array): AudioMode[] {
  const json = String.fromCharCode(...bytes);
  const catalog: unknown = JSON.parse(json);
  if (typeof catalog !== 'object' || catalog === null || !('version' in catalog) ||
      catalog.version !== 1 || !('modes' in catalog) || !Array.isArray(catalog.modes) ||
      catalog.modes.length === 0 || catalog.modes.length > 25) {
    throw new Error('Invalid or unsupported Visioball audio catalog.');
  }
  const ids = new Set<string>();
  const indices = new Set<number>();
  return catalog.modes.map((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null || !('index' in entry) ||
        typeof entry.index !== 'number' || !Number.isInteger(entry.index) ||
        entry.index < 0 || entry.index >= 25 || indices.has(entry.index) ||
        !('name' in entry) || typeof entry.name !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/.test(entry.name) ||
        !('type' in entry) || !['sf2', 'wav', 'synth'].includes(String(entry.type))) {
      throw new Error('Invalid Visioball audio catalog entry.');
    }
    const id = entry.name.toLowerCase().replace(/[ _]+/g, '-');
    if (ids.has(id)) throw new Error('Duplicate Visioball audio name.');
    ids.add(id);
    indices.add(entry.index);
    return {
      id, title: entry.name, index: entry.index, command: `MODE:${entry.index}`,
      category: entry.type === 'sf2' ? 'SoundFont' : entry.type === 'wav' ? 'WAV DSP' : 'Synth',
    };
  });
}

export type DeviceStatus = {
  lightEnabled: boolean;
  lightIntensity: number;
  audioPlaying: boolean;
  audioVolume: number;
  batteryLevel: number | null;
  batteryIsCharging: boolean | null;
  audioModeIndex: number | null;
};

export function decodeDeviceStatus(bytes: Uint8Array): DeviceStatus {
  if (!((bytes.length === 5 && bytes[0] === 1) || (bytes.length === 6 && bytes[0] === 2)) ||
      (bytes.length === 6 && bytes[5] !== 255 && bytes[5] >= 25) || (bytes[1] & 0xe0) !== 0 ||
      bytes[3] > 100 || ((bytes[1] & 4) !== 0 && bytes[4] > 100) ||
      ((bytes[1] & 16) !== 0 && (bytes[1] & 8) === 0)) {
    throw new Error('Invalid or unsupported Visioball status packet.');
  }
  const flags = bytes[1];
  return {
    lightEnabled: (flags & 1) !== 0,
    audioPlaying: (flags & 2) !== 0,
    batteryLevel: (flags & 4) !== 0 ? bytes[4] : null,
    batteryIsCharging: (flags & 8) !== 0 ? (flags & 16) !== 0 : null,
    lightIntensity: bytes[2],
    audioVolume: bytes[3],
    audioModeIndex: bytes[0] === 2 && bytes[5] !== 255 ? bytes[5] : null,
  };
}
