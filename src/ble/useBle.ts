/**
 * useBle.ts  (src/ble/useBle.ts)
 *
 * De schone API voor de UI. Nieuw: sendGame() en gameProgress.
 */

import { useEffect, useState, useCallback } from 'react';
import { BleService, ESP32_DEVICE_NAME } from './BleService';
import { Game } from './gameTypes';

export interface GameProgress {
  sent: number;
  total: number;
}

export function useBle() {
  const [state, setState] = useState(BleService.getConnectionState());
  const [lastData, setLastData] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gameProgress, setGameProgress] = useState<GameProgress | null>(null);

  useEffect(() => {
    const unsubState = BleService.onStateChange(setState);
    const unsubData = BleService.onData(setLastData);
    return () => {
      unsubState();
      unsubData();
    };
  }, []);

  const connect = useCallback(async (deviceName: string = ESP32_DEVICE_NAME) => {
    setError(null);
    try {
      await BleService.connectToDevice(deviceName);
    } catch (err: any) {
      setError(err.message ?? 'Verbinden mislukt');
    }
  }, []);

  const disconnect = useCallback(async () => {
    await BleService.disconnect();
  }, []);

  const sendCommand = useCallback(async (command: string) => {
    setError(null);
    try {
      await BleService.sendCommand(command);
    } catch (err: any) {
      setError(err.message ?? 'Versturen mislukt');
    }
  }, []);

  const sendGame = useCallback(async (game: Game) => {
    setError(null);
    setGameProgress({ sent: 0, total: 0 });
    try {
      await BleService.sendGame(game, (sent, total) => setGameProgress({ sent, total }));
    } catch (err: any) {
      setError(err.message ?? 'Game versturen mislukt');
    } finally {
      setGameProgress(null);
    }
  }, []);

  return { state, lastData, error, gameProgress, connect, disconnect, sendCommand, sendGame };
}