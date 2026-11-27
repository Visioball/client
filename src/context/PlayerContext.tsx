import { createContext, Dispatch, ReactNode, SetStateAction, useContext, useState } from 'react';

export const AUDIO_MODES = [
  { id: 'music-box', title: '000_010 Music Box', category: 'SoundFont', command: 'MODE:0' },
  { id: 'bowed-glass', title: '000_092 Bowed Glass', category: 'SoundFont', command: 'MODE:1' },
  { id: 'metal-pad', title: '000_093 Metal Pad', category: 'SoundFont', command: 'MODE:2' },
  { id: 'rain', title: '001_122 Rain', category: 'SoundFont', command: 'MODE:3' },
  { id: 'bubble', title: '005_122 Bubble', category: 'SoundFont', command: 'MODE:4' },
  { id: 'wav', title: 'WAV', category: 'DSP mode', command: 'MODE:5' },
  { id: 'mozzi', title: 'Mozzi', category: 'Synth mode', command: 'MODE:6' },
] as const;

export type AudioMode = typeof AUDIO_MODES[number];

type PlayerStateType = {
  isPlaying: boolean;
  modeIndex: number;
  volume: number;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setModeIndex: Dispatch<SetStateAction<number>>;
  setVolume: Dispatch<SetStateAction<number>>;
};

const PlayerStateContext = createContext<PlayerStateType>({
  isPlaying: false,
  modeIndex: 0,
  volume: 5,
  setIsPlaying: () => {},
  setModeIndex: () => {},
  setVolume: () => {},
});

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [modeIndex, setModeIndex] = useState(0);
  const [volume, setVolume] = useState(5);

  return (
    <PlayerStateContext.Provider value={{ isPlaying, modeIndex, volume, setIsPlaying, setModeIndex, setVolume }}>
      {children}
    </PlayerStateContext.Provider>
  );
}

export const usePlayerState = () => useContext(PlayerStateContext);
