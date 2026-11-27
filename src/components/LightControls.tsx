import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { useI18n } from '@/src/context/I18nContext';
import { ThemeColors, useTheme } from '@/src/context/ThemeContext';
import { useBluetoothSession } from '@/src/hooks/useBluetoothSession';
import { useLatestValueSender } from '@/src/hooks/useLatestValueSender';
import { getBluetoothSessionSnapshot, setBallLightEnabled, setBallLightIntensity, waitForDeviceStatus } from '@/src/services/bluetoothService';

import { LevelControl } from './LevelControl';

function makeStyles(theme: ThemeColors) {
  return StyleSheet.create({
    hint: { color: theme.textMuted, fontSize: 11, marginTop: 4 },
    error: { color: '#EF4444', fontSize: 12, marginTop: 4 },
  });
}

export function LightControls() {
  const { theme } = useTheme();
  const { t } = useI18n();
  const { isConnected, canSendCommands, connectedDevice, deviceStatus, deviceStatusError } = useBluetoothSession();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [brightness, setBrightness] = useState(0);
  const [toggleSending, setToggleSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggleSendingRef = useRef(false);
  const pendingRef = useRef(false);
  const lightIntensity = deviceStatus?.lightIntensity;

  useEffect(() => {
    if (lightIntensity !== undefined && !pendingRef.current) setBrightness(Math.round(lightIntensity * 100 / 255));
  }, [lightIntensity]);

  const sendBrightness = useLatestValueSender(isConnected ? connectedDevice?.id ?? null : null, {
    send: value => setBallLightIntensity(Math.round(value * 255 / 100)),
    confirm: (value, signal) => waitForDeviceStatus(
      status => status.lightIntensity === Math.round(value * 255 / 100), signal
    ),
    onSettled: value => {
      pendingRef.current = false;
      setBrightness(value);
      setError(null);
    },
    onError: (reason, hasPendingValue) => {
      if (!hasPendingValue) {
        pendingRef.current = false;
        const status = getBluetoothSessionSnapshot().deviceStatus;
        if (status) setBrightness(Math.round(status.lightIntensity * 100 / 255));
      }
      setError(`${t('cmdFailed')}: ${reason instanceof Error ? reason.message : t('bleNotReady')}`);
    },
  });

  useEffect(() => {
    pendingRef.current = false;
  }, [isConnected, connectedDevice?.id]);

  const changeBrightness = (value: number) => {
    if (!isConnected || !canSendCommands || !deviceStatus) return;
    pendingRef.current = true;
    setBrightness(value);
    setError(null);
    sendBrightness(value);
  };

  const toggleLight = async () => {
    if (!isConnected || !canSendCommands || !deviceStatus || toggleSendingRef.current) return;
    const enabled = !deviceStatus.lightEnabled;
    toggleSendingRef.current = true;
    setToggleSending(true);
    setError(null);
    try {
      await setBallLightEnabled(enabled);
      await waitForDeviceStatus(status => status.lightEnabled === enabled);
    } catch (reason) {
      setError(`${t('cmdFailed')}: ${reason instanceof Error ? reason.message : t('bleNotReady')}`);
    } finally {
      toggleSendingRef.current = false;
      setToggleSending(false);
    }
  };

  return (
    <View>
      <LevelControl
        label={t('lightBrightness')}
        buttonLabel={t(deviceStatus?.lightEnabled ? 'lightOff' : 'lightOn')}
        icon={deviceStatus?.lightEnabled ? 'bulb' : 'bulb-outline'}
        value={brightness}
        valueKnown={Boolean(deviceStatus)}
        disabled={!isConnected || !canSendCommands || !deviceStatus}
        buttonDisabled={toggleSending}
        onToggle={() => void toggleLight()}
        onValueChange={changeBrightness}
        onSlidingComplete={changeBrightness}
      />
      {!isConnected ? <Text style={styles.hint}>{t('connectFirst')}</Text> : null}
      {isConnected && !deviceStatus ? <Text style={styles.error}>{t('statusUnavailable')}{deviceStatusError ? `: ${deviceStatusError}` : ''}</Text> : null}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </View>
  );
}
