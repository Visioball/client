/**
 * useBle.ts  (src/ble/useBle.ts)
 *
 * De schone API voor de UI. Nieuw: sendGame() en gameProgress.
 */

import { useEffect, useState, useCallback } from 'react';
import { BleService, ESP32_DEVICE_NAME } from './BleService';
import type { Device } from 'react-native-ble-plx';
import { Game } from './gameTypes';

export interface GameProgress {
  sent: number;
  total: number;
}

export function useBle() {
  const [state, setState] = useState(BleService.getConnectionState());
  const [lastData, setLastData] = useState<string | null>(null);
  const [battery, setBattery] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gameProgress, setGameProgress] = useState<GameProgress | null>(null);

  useEffect(() => {
    const unsubState = BleService.onStateChange((next) => {
      setState(next);
      if (next === 'idle' || next === 'error') {
        setLastData(null);
        setBattery(null);
      }
    });
    const unsubData = BleService.onData((data) => {
      setLastData(data);
      try {
        const message = JSON.parse(data);
        const level = typeof message?.battery === 'number' ? message.battery : message?.battery?.level;
        if (typeof level === 'number' && Number.isFinite(level) && level >= 0 && level <= 100) {
          setBattery(level);
        }
      } catch {
        // De bal kan ook tekstmeldingen versturen.
      }
    });
    return () => {
      unsubState();
      unsubData();
    };
  }, []);

  const connect = useCallback(async (device: string | Device = ESP32_DEVICE_NAME) => {
    setError(null);
    try {
      await BleService.connectToDevice(device);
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
      return true;
    } catch (err: any) {
      setError(err.message ?? 'Versturen mislukt');
      return false;
    }
  }, []);

  const sendGame = useCallback(async (game: Game) => {
    setError(null);
    setGameProgress({ sent: 0, total: 0 });
    try {
      await BleService.sendGame(game, (sent, total) => setGameProgress({ sent, total }));
      return true;
    } catch (err: any) {
      setError(err.message ?? 'Game versturen mislukt');
      return false;
    } finally {
      setGameProgress(null);
    }
  }, []);

  return { state, lastData, battery, error, gameProgress, connect, disconnect, sendCommand, sendGame };
}