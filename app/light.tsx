import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Image, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LightControls } from '@/src/components/LightControls';
import { useI18n } from '@/src/context/I18nContext';
import { ThemeColors, useTheme } from '@/src/context/ThemeContext';
import { useBluetoothSession } from '@/src/hooks/useBluetoothSession';
import { useLatestValueSender } from '@/src/hooks/useLatestValueSender';
import { LightEffect, setBallLightColor, setBallLightEffect } from '@/src/services/bluetoothService';
import { hueColor, hueFromPosition } from '@/src/utils/hueWheel';

const RING_SIZE = 250;
const RING_RADIUS = 107.5;
const MARKER_SIZE = 20;
const EFFECTS: { value: LightEffect; label: string }[] = [
  { value: 0, label: 'lightHorizontalSplit' },
  { value: 1, label: 'lightSolid' },
  { value: 2, label: 'lightLavaGlow' },
];

function colorStyle(hue: number) {
  const { r, g, b } = hueColor(hue);
  return `rgb(${r}, ${g}, ${b})`;
}

function makeStyles(theme: ThemeColors) {
  return StyleSheet.create({
    safe: { flex: 1, backgroundColor: theme.bg },
    header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12, gap: 16 },
    title: { color: theme.text, fontSize: 16, fontWeight: '800', letterSpacing: 2 },
    content: { padding: 20, paddingBottom: 40, gap: 20 },
    card: { backgroundColor: theme.card, borderColor: theme.borderAccent, borderWidth: 1, borderRadius: 20, padding: 18, gap: 14 },
    label: { color: theme.textSubtle, fontSize: 11, fontWeight: '800', letterSpacing: 2 },
    hint: { color: theme.textMuted, fontSize: 12, lineHeight: 18 },
    error: { color: '#EF4444', fontSize: 12 },
    ring: { width: RING_SIZE, height: RING_SIZE, alignSelf: 'center', alignItems: 'center', justifyContent: 'center', touchAction: 'none' },
    ringImage: { position: 'absolute', width: RING_SIZE, height: RING_SIZE },
    marker: { position: 'absolute', width: MARKER_SIZE, height: MARKER_SIZE, borderRadius: MARKER_SIZE / 2, borderWidth: 3, borderColor: '#1f2937' },
    center: { width: 166, height: 166, borderRadius: 83, backgroundColor: theme.bgDeep, alignItems: 'center', justifyContent: 'center' },
    effects: { gap: 8 },
    effect: { paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.borderAccent },
    selectedEffect: { borderColor: theme.accent, backgroundColor: theme.cardAlt },
    effectText: { color: theme.text, fontSize: 14, fontWeight: '700' },
    disabled: { opacity: 0.45 },
  });
}

export default function LightScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const { t } = useI18n();
  const { isConnected, canSendCommands, connectedDevice } = useBluetoothSession();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [hue, setHue] = useState(0);
  const [effect, setEffect] = useState<LightEffect | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const session = useRef(0);
  const busy = useRef(false);
  const ready = isConnected && canSendCommands && Boolean(connectedDevice);
  const interaction = useRef({ ready: false, hue: 0, change: (_value: number) => {} });
  const start = useRef({ x: 0, y: 0 });

  const sendHue = useLatestValueSender(ready ? connectedDevice?.id ?? null : null, {
    send: value => setBallLightColor(hueColor(value)),
    confirm: async () => {},
    onSettled: () => setError(null),
    onError: reason => {
      setError(`${t('cmdFailed')}: ${reason instanceof Error ? reason.message : t('bleNotReady')}`);
    },
  });
  interaction.current = {
    ready: ready && !sending,
    hue,
    change: value => {
      setHue(value);
      setError(null);
      sendHue(value);
    },
  };

  const panResponder = useMemo(() => {
    const update = (x: number, y: number) => {
      const value = hueFromPosition(x, y, RING_SIZE);
      if (value !== null && interaction.current.ready) interaction.current.change(value);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: event => {
        const { locationX, locationY } = event.nativeEvent;
        const distance = Math.hypot(locationX - RING_SIZE / 2, locationY - RING_SIZE / 2);
        return interaction.current.ready && distance >= 83 && distance <= RING_SIZE / 2;
      },
      onPanResponderGrant: event => {
        start.current = { x: event.nativeEvent.locationX, y: event.nativeEvent.locationY };
        update(start.current.x, start.current.y);
      },
      onPanResponderMove: (_, gesture) => update(start.current.x + gesture.dx, start.current.y + gesture.dy),
      onPanResponderRelease: (_, gesture) => update(start.current.x + gesture.dx, start.current.y + gesture.dy),
      onPanResponderTerminationRequest: () => false,
    });
  }, []);

  useEffect(() => {
    session.current += 1;
    busy.current = false;
    setSending(false);
    setHue(0);
    setEffect(null);
    setError(null);
    return () => { session.current += 1; };
  }, [isConnected, connectedDevice?.id]);

  const send = async (command: () => Promise<void>, onSent: () => void) => {
    if (!ready || busy.current) return;
    const currentSession = session.current;
    busy.current = true;
    setSending(true);
    setError(null);
    try {
      await command();
      if (session.current === currentSession) onSent();
    } catch (reason) {
      if (session.current === currentSession) {
        setError(`${t('cmdFailed')}: ${reason instanceof Error ? reason.message : t('bleNotReady')}`);
      }
    } finally {
      if (session.current === currentSession) {
        busy.current = false;
        setSending(false);
      }
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('lightBack')} onPress={() => router.back()}>
          <Ionicons name="chevron-back" size={28} color={theme.accent} />
        </Pressable>
        <Text style={styles.title}>{t('lightScreenTitle')}</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <LightControls />
        </View>
        <View style={styles.card}>
          <Text style={styles.label}>{t('lightColor')}</Text>
          <View
            {...panResponder.panHandlers}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={t('lightHue')}
            accessibilityState={{ disabled: !ready || sending }}
            accessibilityValue={{ min: 0, max: 359, now: hue, text: `${hue}°` }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={event => {
              if (!interaction.current.ready) return;
              const delta = event.nativeEvent.actionName === 'increment' ? 1 :
                event.nativeEvent.actionName === 'decrement' ? -1 : 0;
              if (delta) interaction.current.change((interaction.current.hue + delta + 360) % 360);
            }}
            style={[styles.ring, (!ready || sending) && styles.disabled]}>
            <View pointerEvents="none" style={styles.ringImage}>
              <Image source={require('@/assets/images/hue-wheel.png')} style={styles.ringImage} />
            </View>
            <View pointerEvents="none" style={[styles.marker, {
              backgroundColor: colorStyle(hue),
              left: RING_SIZE / 2 + RING_RADIUS * Math.sin(hue * Math.PI / 180) - MARKER_SIZE / 2,
              top: RING_SIZE / 2 - RING_RADIUS * Math.cos(hue * Math.PI / 180) - MARKER_SIZE / 2,
            }]} />
            <View pointerEvents="none" style={[styles.center, { backgroundColor: colorStyle(hue) }]} />
          </View>
        </View>
        <View style={styles.card}>
          <Text style={styles.label}>{t('lightEffects')}</Text>
          <View style={[styles.effects, (!ready || sending) && styles.disabled]}>
            {EFFECTS.map(item => (
              <Pressable
                key={item.value}
                accessibilityRole="button"
                accessibilityState={{ disabled: !ready || sending, selected: effect === item.value }}
                disabled={!ready || sending}
                onPress={() => void send(() => setBallLightEffect(item.value), () => setEffect(item.value))}
                style={[styles.effect, effect === item.value && styles.selectedEffect]}>
                <Text style={styles.effectText}>{t(item.label)}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.hint}>{t('lightEffectHint')}</Text>
          <Text style={styles.hint}>{t('lightUnconfirmed')}</Text>
          {!ready ? <Text style={styles.hint}>{t('connectFirst')}</Text> : null}
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
