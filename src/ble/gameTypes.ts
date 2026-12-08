/**
 * gameTypes.ts — het datacontract voor de app, de bal (ESP32) en de server.
 *
 * LET OP: de velden per effect (color, frequencyHz, enz.) zijn een eerste
 * voorstel. Pas ze aan zodra het team de echte parameters heeft vastgelegd.
 * De enum-waarden komen uit het team: HorizontalSplit, Solid, Beep, Synth,
 * SoundFont, SpotiFyle.
 */

// ---------- Enums (tekst in JSON, zodat de ESP32 ze makkelijk kan lezen) ----------

export enum LightEffect {
  HorizontalSplit = 'HorizontalSplit',
  Solid = 'Solid',
}

export enum SoundEffect {
  Beep = 'Beep',
  Synth = 'Synth',
  SoundFont = 'SoundFont',
  SpotiFyle = 'SpotiFyle',
}

// ---------- Licht-parameters per effect ----------

export interface SolidLight {
  effect: LightEffect.Solid;
  color: string; // "#RRGGBB"
}

export interface HorizontalSplitLight {
  effect: LightEffect.HorizontalSplit;
  topColor: string; // "#RRGGBB"
  bottomColor: string; // "#RRGGBB"
}

export type LightConfig = SolidLight | HorizontalSplitLight;

// ---------- Geluid-parameters per effect ----------

export interface BeepSound {
  effect: SoundEffect.Beep;
  frequencyHz: number;
}

export interface SynthSound {
  effect: SoundEffect.Synth;
  note: string; // bv. "C4"
  waveform: 'sine' | 'square' | 'saw' | 'triangle';
}

export interface SoundFontSound {
  effect: SoundEffect.SoundFont;
  preset: number; // instrument-nummer in de soundfont
  note: string; // bv. "C4"
}

export interface SpotiFyleSound {
  effect: SoundEffect.SpotiFyle;
  trackId: string;
}

export type SoundConfig = BeepSound | SynthSound | SoundFontSound | SpotiFyleSound;

// ---------- Game ----------

export interface GameStep {
  durationMs: number;
  light?: LightConfig; // optioneel: een stap mag alleen geluid hebben
  sound?: SoundConfig; // optioneel: een stap mag alleen licht hebben
}

export interface Game {
  id: string;
  name: string;
  steps: GameStep[];
}

// ---------- Live data (bal -> app) ----------

export interface LiveData {
  battery: number; // 0-100
  volume: number; // 0-100
  playing: boolean;
  light: number; // lichtsterkte (sensorwaarde)
}

// ---------- Besturing (app -> bal) ----------

export interface ControlCommand {
  cmd: 'set';
  volume?: number;
  playing?: boolean;
}

// ---------- Voorbeeld ----------

export const exampleGame: Game = {
  id: 'game-001',
  name: 'Mijn eerste game',
  steps: [
    {
      durationMs: 1000,
      light: { effect: LightEffect.Solid, color: '#FF0000' },
      sound: { effect: SoundEffect.Beep, frequencyHz: 440 },
    },
    {
      durationMs: 1500,
      light: {
        effect: LightEffect.HorizontalSplit,
        topColor: '#0000FF',
        bottomColor: '#00FF00',
      },
      sound: { effect: SoundEffect.Synth, note: 'C4', waveform: 'sine' },
    },
  ],
};
