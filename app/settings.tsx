import { Ionicons } from '@expo/vector-icons';
import * as Notifications from 'expo-notifications';
import type { Href } from 'expo-router';
import { useLocalSearchParams, useRouter } from 'expo-router';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Alert,
    BackHandler,
    Platform,
    Pressable,
    ScrollView,
    StatusBar,
    StyleSheet,
    Switch,
    Text,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppSettings } from '@/src/context/AppSettingsContext';
import { useI18n } from '@/src/context/I18nContext';
import { ThemeColors, useTheme } from '@/src/context/ThemeContext';
import { useBluetoothSession } from '@/src/hooks/useBluetoothSession';
import { LOCALES, Locale } from '@/src/i18n/translations';
import { clearRememberedBallDevice, readBallOtaStatus, setBallOtaEnabled } from '@/src/services/bluetoothService';
import { clearDevicePreset } from '@/src/services/devicePresetStorage';

function makeStyles(theme: ThemeColors) {
  return StyleSheet.create({
    safeArea: {
      flex: 1,
      backgroundColor: theme.bg,
      paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0,
    },
    header: {
      alignItems: 'center',
      flexDirection: 'row',
      paddingBottom: 14,
      paddingHorizontal: 8,
      paddingTop: 8,
    },
    backButton: { alignItems: 'center', height: 44, justifyContent: 'center', width: 44 },
    headerTitle: { color: theme.text, flex: 1, fontSize: 18, fontWeight: '800', textAlign: 'center' },
    headerSpacer: { width: 44 },
    content: { paddingBottom: 32, paddingHorizontal: 16 },
    section: { marginBottom: 22 },
    sectionTitle: {
      color: theme.textSubtle,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1,
      marginBottom: 8,
      marginHorizontal: 4,
    },
    card: {
      backgroundColor: theme.card,
      borderColor: theme.borderAccent,
      borderRadius: 18,
      borderWidth: 1,
      overflow: 'hidden',
    },
    row: {
      alignItems: 'center',
      flexDirection: 'row',
      minHeight: 56,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    dangerRow: { backgroundColor: 'rgba(251,113,133,0.08)' },
    rowText: { flex: 1, paddingRight: 12 },
    rowLabel: { color: theme.text, fontSize: 15, fontWeight: '600' },
    rowSubtitle: { color: theme.textMuted, fontSize: 12, fontWeight: '500', marginTop: 3 },
    rowError: { color: theme.danger, fontSize: 12, paddingHorizontal: 16, paddingBottom: 10 },
    separator: { backgroundColor: theme.separator, height: 1, marginLeft: 16 },
    dangerText: { color: theme.danger },
    langRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      paddingHorizontal: 16,
      paddingVertical: 14,
    },
    langPill: {
      borderRadius: 22,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: 14,
      paddingVertical: 8,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: theme.bgDeep,
    },
    langPillActive: {
      borderColor: theme.accent,
      backgroundColor: 'rgba(69,220,192,0.14)',
    },
    langPillText: { color: theme.textMuted, fontSize: 13, fontWeight: '700' },
    langPillTextActive: { color: theme.accent },
    pressed: { opacity: 0.72 },
  });
}

type SectionProps = { children: ReactNode; title: string; styles: ReturnType<typeof makeStyles> };
function Section({ children, styles, title }: SectionProps) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Separator({ styles }: { styles: ReturnType<typeof makeStyles> }) {
  return <View style={styles.separator} />;
}

type ToggleRowProps = {
  disabled?: boolean;
  label: string;
  onValueChange: (value: boolean) => void;
  styles: ReturnType<typeof makeStyles>;
  subtitle: string;
  theme: ThemeColors;
  value: boolean;
};
function ToggleRow({ disabled = false, label, onValueChange, styles, subtitle, theme, value }: ToggleRowProps) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowSubtitle}>{subtitle}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        disabled={disabled}
        ios_backgroundColor="rgba(128,128,128,0.2)"
        onValueChange={onValueChange}
        thumbColor="#FFFFFF"
        trackColor={{ false: 'rgba(128,128,128,0.2)', true: theme.accent }}
        value={value}
      />
    </View>
  );
}

type MenuRowProps = {
  danger?: boolean;
  hideChevron?: boolean;
  label: string;
  onPress?: () => void;
  styles: ReturnType<typeof makeStyles>;
  subtitle?: string;
};
function MenuRow({ danger = false, hideChevron = false, label, onPress, styles, subtitle }: MenuRowProps) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, danger && styles.dangerRow, pressed && styles.pressed]}
    >
      <View style={styles.rowText}>
        <Text style={[styles.rowLabel, danger && styles.dangerText]}>{label}</Text>
        {subtitle ? <Text style={styles.rowSubtitle}>{subtitle}</Text> : null}
      </View>
      {!hideChevron && <Ionicons color="#7A8CAE" name="chevron-forward" size={18} />}
    </Pressable>
  );
}

type StaticRowProps = { label: string; styles: ReturnType<typeof makeStyles>; subtitle?: string };
function StaticRow({ label, styles, subtitle }: StaticRowProps) {
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {subtitle ? <Text style={styles.rowSubtitle}>{subtitle}</Text> : null}
      </View>
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const { isDark, resetTheme, theme, toggleTheme } = useTheme();
  const { locale, resetLocale, setLocale, t } = useI18n();
  const { connectedDevice, disconnectFromBall, isConnected } = useBluetoothSession();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [otaActive, setOtaActive] = useState<boolean | null>(null);
  const [otaError, setOtaError] = useState<string | null>(null);
  const [otaSending, setOtaSending] = useState(false);
  const otaSendingRef = useRef(false);
  const otaSession = useRef(0);
  const otaRequest = useRef(0);
  const connectedDeviceId = connectedDevice?.id;
  const appVersion = '1.4.0';
  const {
    batteryWarnings,
    connectionAlerts,
    pushNotifications,
    resetNotificationSettings,
    setBatteryWarnings,
    setConnectionAlerts,
    setPushNotifications,
  } = useAppSettings();

  useEffect(() => {
    const session = ++otaSession.current;
    otaSendingRef.current = false;
    setOtaSending(false);
    setOtaActive(null);
    setOtaError(null);
    if (!isConnected || !connectedDeviceId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const request = otaRequest.current;
      try {
        const active = await readBallOtaStatus();
        if (otaSession.current === session && otaRequest.current === request && !otaSendingRef.current) {
          setOtaActive(active);
          setOtaError(null);
        }
      } catch (reason) {
        if (otaSession.current === session && otaRequest.current === request && !otaSendingRef.current) {
          setOtaActive(null);
          setOtaError(reason instanceof Error ? reason.message : String(reason));
        }
      } finally {
        if (otaSession.current === session) timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      otaSession.current += 1;
      if (timer) clearTimeout(timer);
    };
  }, [isConnected, connectedDeviceId]);

  const changeOta = async (enabled: boolean) => {
    if (!isConnected || otaActive === null || otaSendingRef.current) return;
    const session = otaSession.current;
    otaRequest.current += 1;
    otaSendingRef.current = true;
    setOtaSending(true);
    setOtaError(null);
    try {
      await setBallOtaEnabled(enabled);
      if (otaSession.current === session) setOtaActive(enabled);
    } catch (reason) {
      if (otaSession.current === session) {
        setOtaError(`${t('cmdFailed')}: ${reason instanceof Error ? reason.message : t('bleNotReady')}`);
      }
    } finally {
      if (otaSession.current === session) {
        otaSendingRef.current = false;
        setOtaSending(false);
      }
    }
  };

  const resetToDefaults = async () => {
    try {
      resetNotificationSettings();
      resetTheme();
      resetLocale();

      if (isConnected) {
        await disconnectFromBall();
      }
      await clearRememberedBallDevice();
      await clearDevicePreset();

      await Promise.all([
        Notifications.cancelAllScheduledNotificationsAsync().catch(() => {}),
        Notifications.dismissAllNotificationsAsync().catch(() => {}),
        Notifications.setBadgeCountAsync(0).catch(() => {}),
        Platform.OS === 'android'
          ? Notifications.deleteNotificationChannelAsync('connection-alerts').catch(() => {})
          : Promise.resolve(),
      ]);

      Alert.alert(t('factoryResetDoneTitle'), t('factoryResetDoneMessage'));
    } catch (e) {
      Alert.alert(t('factoryResetTitle'), e instanceof Error ? e.message : 'Could not reset app settings.');
    }
  };

  const confirmFactoryReset = () => {
    Alert.alert(
      t('factoryResetTitle'),
      t('factoryResetMessage'),
      [
        { style: 'cancel', text: t('cancel') },
        { onPress: () => void resetToDefaults(), style: 'destructive', text: t('reset') },
      ]
    );
  };

  const handleBack = useCallback(() => {
    if (from === 'landing') {
      router.replace({
        pathname: '/landing',
        params: { refresh: Date.now().toString() },
      });
      return;
    }

    router.back();
  }, [from, router]);

  useEffect(() => {
    if (from !== 'landing') {
      return;
    }

    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });

    return () => subscription.remove();
  }, [from, handleBack]);

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle={theme.statusBarStyle} />

      <View style={styles.header}>
        <Pressable
          accessibilityLabel="Go back"
          onPress={handleBack}
          style={({ pressed }) => [styles.backButton, pressed && styles.pressed]}
        >
          <Ionicons color={theme.accent} name="chevron-back" size={26} />
        </Pressable>
        <Text style={styles.headerTitle}>{t('appSettings')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

        <Section styles={styles} title={t('appearance')}>
          <ToggleRow
            label={t('darkMode')}
            onValueChange={toggleTheme}
            styles={styles}
            subtitle={t('darkModeDesc')}
            theme={theme}
            value={isDark}
          />
        </Section>

        <Section styles={styles} title={t('language')}>
          <View style={styles.langRow}>
            {LOCALES.map((loc) => (
              <Pressable
                key={loc.code}
                onPress={() => setLocale(loc.code as Locale)}
                style={({ pressed }) => [
                  styles.langPill,
                  locale === loc.code && styles.langPillActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={{ fontSize: 16 }}>{loc.flag}</Text>
                <Text style={[styles.langPillText, locale === loc.code && styles.langPillTextActive]}>
                  {loc.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </Section>

        <Section styles={styles} title={t('notifications')}>
          <ToggleRow
            label={t('pushNotifications')}
            onValueChange={setPushNotifications}
            styles={styles}
            subtitle={t('pushNotificationsDesc')}
            theme={theme}
            value={pushNotifications}
          />
          <Separator styles={styles} />
          <ToggleRow
            label={t('connectionAlerts')}
            onValueChange={setConnectionAlerts}
            styles={styles}
            subtitle={t('connectionAlertsDesc')}
            theme={theme}
            value={connectionAlerts}
          />
          <Separator styles={styles} />
          <ToggleRow
            label={t('batteryWarnings')}
            onValueChange={setBatteryWarnings}
            styles={styles}
            subtitle={t('batteryWarningsDesc')}
            theme={theme}
            value={batteryWarnings}
          />
        </Section>

        <Section styles={styles} title={t('device')}>
          <StaticRow label={t('deviceName')} styles={styles} subtitle="VisioBall · Device A4" />
          <Separator styles={styles} />
          <MenuRow
            label={t('firmware')}
            onPress={() => router.push('/firmware-history' as Href)}
            styles={styles}
            subtitle={t('firmwareUpToDate')}
          />
          <Separator styles={styles} />
          <ToggleRow
            disabled={!isConnected || otaActive === null || otaSending}
            label={t('otaMode')}
            onValueChange={value => void changeOta(value)}
            styles={styles}
            subtitle={`${t('otaModeDesc')}${!isConnected ? ` ${t('connectFirst')}` : ''}`}
            theme={theme}
            value={otaActive ?? false}
          />
          {otaError ? <Text accessibilityRole="alert" style={styles.rowError}>{otaError}</Text> : null}
          <Separator styles={styles} />
          <MenuRow
            danger
            label={t('factoryReset')}
            onPress={confirmFactoryReset}
            styles={styles}
            subtitle={t('factoryResetDesc')}
          />
        </Section>

        <Section styles={styles} title={t('about')}>
          <MenuRow label={t('privacyPolicy')} onPress={() => router.push('/privacy' as Href)} styles={styles} />
          <Separator styles={styles} />
          <MenuRow label={t('termsOfService')} onPress={() => router.push('/terms' as Href)} styles={styles} />
          <Separator styles={styles} />
          <MenuRow hideChevron label={t('appVersion')} styles={styles} subtitle={appVersion} />
        </Section>

      </ScrollView>
    </SafeAreaView>
  );
}

