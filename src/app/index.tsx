import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { Device } from 'react-native-ble-plx';

import { BleService } from '../ble/BleService';
import { useBle } from '../ble/useBle';
import { GameEditor } from '../components/game-editor';

const statusText = {
  idle: 'Niet verbonden',
  requestingPermissions: 'Bluetooth-toegang aanvragen…',
  scanning: 'Zoeken…',
  connecting: 'Verbinden…',
  connected: 'Verbonden',
  sendingGame: 'Configuratie versturen…',
  disconnecting: 'Verbinding verbreken…',
  error: 'Verbindingsfout',
};

function Action({ label, onPress, disabled = false, secondary = false }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.secondary,
        (disabled || pressed) && styles.dimmed,
      ]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{label}</Text>
    </Pressable>
  );
}

export default function HomeScreen() {
  const { state, battery, error, gameProgress, connect, disconnect, sendCommand, sendGame } = useBle();
  const [devices, setDevices] = useState<Device[]>([]);
  const [scanState, setScanState] = useState<'idle' | 'scanning' | 'done'>('idle');
  const [scanError, setScanError] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [volume, setVolume] = useState(50);
  const [sendingControl, setSendingControl] = useState(false);
  const [configurationSent, setConfigurationSent] = useState(false);
  const controlPending = useRef(false);

  const connected = state === 'connected' || state === 'sendingGame';
  const canDiscover = state === 'idle' || state === 'error';
  const canControl = state === 'connected' && !sendingControl;

  useEffect(() => {
    if (connected) return;
    setConfigurationSent(false);
    setVolume(50);
  }, [connected]);

  async function scan() {
    setScanError(null);
    setDevices([]);
    setScanState('scanning');
    try {
      await BleService.discoverDevices((device) => {
        setDevices((current) => current.some((item) => item.id === device.id)
          ? current
          : [...current, device]);
      });
    } catch (issue) {
      setScanError(issue instanceof Error ? issue.message : 'Zoeken mislukt');
    } finally {
      setScanState('done');
    }
  }

  async function control(command: { cmd: 'set'; volume?: number; playing?: boolean } | { cmd: 'next' }) {
    if (controlPending.current) return;
    controlPending.current = true;
    setSendingControl(true);
    try {
      if (await sendCommand(JSON.stringify(command)) && 'volume' in command && command.volume !== undefined) {
        setVolume(command.volume);
      }
    } finally {
      controlPending.current = false;
      setSendingControl(false);
    }
  }

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={styles.title}>Visiobal</Text>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Bluetooth</Text>
          <Text accessibilityLiveRegion="polite" style={styles.body}>
            {scanState === 'scanning' ? 'Zoeken naar apparaten…' : statusText[state]}
          </Text>
          {connected && <Text style={styles.body}>{deviceName}</Text>}
          {connected ? (
            <Action label="Verbreek verbinding" onPress={disconnect} secondary disabled={!canControl} />
          ) : (
            <Action label="Zoek Bluetooth-apparaten" onPress={scan}
              disabled={!canDiscover || scanState === 'scanning'} />
          )}
          {!connected && devices.map((device) => (
            <Action
              key={device.id}
              label={`${device.name || device.localName || 'Onbekend apparaat'} · ${device.id}`}
              secondary
              disabled={!canDiscover || scanState === 'scanning'}
              onPress={() => {
                setDeviceName(device.name || device.localName || device.id);
                setScanError(null);
                void connect(device);
              }}
            />
          ))}
          {!connected && scanState === 'done' && devices.length === 0 && !scanError && (
            <Text style={styles.body}>Geen Bluetooth-apparaten gevonden.</Text>
          )}
          {(scanError || error) && (
            <Text accessibilityLiveRegion="polite" style={styles.error}>{scanError || error}</Text>
          )}
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Batterij van de bal</Text>
          <Text accessibilityLiveRegion="polite" style={styles.battery}>
            {connected ? battery === null ? 'Wachten op batterijstatus…' : `${battery}%` : 'Verbind eerst met de bal'}
          </Text>
        </View>

        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Afspelen</Text>
          <View style={styles.row}>
            <Action label="Play" disabled={!canControl} onPress={() => control({ cmd: 'set', playing: true })} />
            <Action label="Pauze" disabled={!canControl} onPress={() => control({ cmd: 'set', playing: false })} secondary />
            <Action label="Volgende" disabled={!canControl} onPress={() => control({ cmd: 'next' })} secondary />
          </View>
          <Text style={styles.body}>Volume</Text>
          <View style={styles.row}>
            <Action label="Volume −" disabled={!canControl || volume === 0}
              onPress={() => control({ cmd: 'set', volume: Math.max(0, volume - 10) })} secondary />
            <Action label="Volume +" disabled={!canControl || volume === 100}
              onPress={() => control({ cmd: 'set', volume: Math.min(100, volume + 10) })} secondary />
          </View>
        </View>

        <GameEditor
          canSend={connected}
          sending={gameProgress !== null || sendingControl}
          onSend={async (game) => {
            setConfigurationSent(false);
            setConfigurationSent(await sendGame(game));
          }}
        />
        {gameProgress && (
          <Text style={styles.body}>Versturen… {gameProgress.sent} / {gameProgress.total} bytes</Text>
        )}
        {configurationSent && connected && (
          <Text accessibilityLiveRegion="polite" style={styles.body}>Configuratie verzonden.</Text>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#EFF5F3' },
  content: { padding: 18, paddingBottom: 110, gap: 14, maxWidth: 680, width: '100%', alignSelf: 'center' },
  title: { fontSize: 34, fontWeight: '800', color: '#12352F' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 16, gap: 10 },
  heading: { fontSize: 21, fontWeight: '700', color: '#12352F' },
  body: { fontSize: 16, color: '#26443E' },
  battery: { fontSize: 20, fontWeight: '700', color: '#075948' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 48, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, justifyContent: 'center', backgroundColor: '#075948' },
  buttonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700' },
  secondary: { backgroundColor: '#DDEEE9' },
  secondaryText: { color: '#12352F' },
  dimmed: { opacity: 0.55 },
  error: { color: '#9F2520', fontSize: 15 },
});
