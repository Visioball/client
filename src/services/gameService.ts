import { Platform } from 'react-native';

import { getBluetoothSessionSnapshot, selectBallAudioMode, sendCommandToBall, sendLightConfiguration } from './bluetoothService';

export type ServerGame = {
  id: string;
  title: string;
  definition: {
    audioType: string;
    volume: number;
    light: { type: 'static'; status: true; intensity: number; color: { r: number; g: number; b: number } };
  };
};

export function defaultGameApiUrl(): string {
  if (process.env.EXPO_PUBLIC_GAME_API_URL) return process.env.EXPO_PUBLIC_GAME_API_URL;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.location.protocol === 'https:') {
    return window.location.origin;
  }
  const hostname = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.hostname : 'localhost';
  return `http://${hostname}:8082`;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byte(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255;
}

function parseGame(value: unknown): ServerGame | null {
  if (!object(value) || !object(value.definition)) return null;
  const definition = value.definition;
  if (typeof definition.audioType !== 'string' || !definition.audioType.trim()) {
    throw new Error('Een spel bevat een ongeldig audiotype.');
  }
  const light = definition.light;
  if (typeof value.id !== 'string' || typeof value.title !== 'string' || !value.title.trim() ||
      !byte(definition.volume) || definition.volume > 100 || !object(light) ||
      light.type !== 'static' || light.status !== true || !byte(light.intensity) || !object(light.color) ||
      !byte(light.color.r) || !byte(light.color.g) || !byte(light.color.b)) {
    throw new Error('Een spel bevat ongeldige audio- of lichtinstellingen.');
  }
  return {
    id: value.id,
    title: value.title,
    definition: {
      audioType: definition.audioType,
      volume: definition.volume,
      light: { type: 'static', status: true, intensity: light.intensity,
        color: { r: light.color.r, g: light.color.g, b: light.color.b } },
    },
  };
}

export async function fetchGames(apiUrl: string): Promise<ServerGame[]> {
  const url = new URL(`${apiUrl.trim().replace(/\/+$/, '')}/games`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Voer een geldig HTTP- of HTTPS-serveradres in.');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(url.toString(), { signal: controller.signal });
    if (!response.ok) throw new Error(`Spellen laden mislukt (HTTP ${response.status}).`);
    const data: unknown = await response.json();
    if (!Array.isArray(data)) throw new Error('De server geeft geen spellenlijst terug.');
    return data.map(parseGame).filter((game): game is ServerGame => game !== null);
  } finally {
    clearTimeout(timeout);
  }
}

export async function startGame(game: ServerGame): Promise<number> {
  const validated = parseGame(game);
  if (!validated) throw new Error('Dit audiotype wordt niet ondersteund.');
  const audioModes = getBluetoothSessionSnapshot().audioModes;
  const modeIndex = audioModes.findIndex(mode => mode.id === validated.definition.audioType);
  if (modeIndex < 0) throw new Error('Dit audiotype is niet beschikbaar.');
  await selectBallAudioMode(audioModes[modeIndex].index);
  await sendCommandToBall(`VOL:${validated.definition.volume}`);
  await sendLightConfiguration(validated.definition.light.color, validated.definition.light.intensity);
  await sendCommandToBall('PLAY');
  return modeIndex;
}