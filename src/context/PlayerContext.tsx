import { createContext, Dispatch, ReactNode, SetStateAction, useCallback, useContext, useEffect, useState } from 'react';

import { useBluetoothSession } from '../hooks/useBluetoothSession';

import { selectBallAudioMode, sendCommandToBall } from '../services/bluetoothService';
import type { AudioMode } from '../services/communicationProtocol';

type PlayerStateType = {
  isPlaying: boolean;
  modeIndex: number;
  audioModes: AudioMode[];
  selectMode: (index: number) => Promise<void>;
  volume: number;
  lastAudibleVolume: number;
  setIsPlaying: Dispatch<SetStateAction<boolean>>;
  setModeIndex: Dispatch<SetStateAction<number>>;
  setVolume: Dispatch<SetStateAction<number>>;
};

const PlayerStateContext = createContext<PlayerStateType>({
  isPlaying: false,
  modeIndex: -1,
  audioModes: [],
  selectMode: async () => { throw new Error('Player provider unavailable.'); },
  volume: 5,
  lastAudibleVolume: 5,
  setIsPlaying: () => {},
  setModeIndex: () => {},
  setVolume: () => {},
});

export function PlayerProvider({ children }: { children: ReactNode }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [modeIndex, setModeIndex] = useState(-1);
  const [volume, setVolume] = useState(5);
  const [lastAudibleVolume, setLastAudibleVolume] = useState(5);
  const { deviceStatus, audioModes } = useBluetoothSession();
  const audioVolume = deviceStatus?.audioVolume;
  const audioPlaying = deviceStatus?.audioPlaying;
  const selectedMode = deviceStatus?.audioModeIndex;

  useEffect(() => {
    setModeIndex(audioModes.findIndex(mode => mode.index === selectedMode));
  }, [audioModes, selectedMode]);

  const selectMode = useCallback(async (index: number) => {
    const mode = audioModes[index];
    if (!mode) throw new Error('This audio mode is not available on the connected ball.');
    await selectBallAudioMode(mode.index);
    await sendCommandToBall('PLAY');
  }, [audioModes]);

  useEffect(() => {
    if (volume > 0) setLastAudibleVolume(volume);
  }, [volume]);

  useEffect(() => {
    if (audioVolume !== undefined) setVolume(audioVolume);
  }, [audioVolume]);

  useEffect(() => {
    if (audioPlaying !== undefined) setIsPlaying(audioPlaying);
  }, [audioPlaying]);

  return (
    <PlayerStateContext.Provider value={{ isPlaying, modeIndex, audioModes, selectMode, volume, lastAudibleVolume, setIsPlaying, setModeIndex, setVolume }}>
      {children}
    </PlayerStateContext.Provider>
  );
}

export const usePlayerState = () => useContext(PlayerStateContext);
