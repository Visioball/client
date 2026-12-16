import { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { useI18n } from '../context/I18nContext';
import { useTheme } from '../context/ThemeContext';

type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

declare global {
  interface Window {
    visioballInstallPrompt?: InstallEvent;
  }
}

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIosSafari() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && /Safari/.test(navigator.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent);
}

export function PwaStatus() {
  const { t } = useI18n();
  const { theme } = useTheme();
  const [offline, setOffline] = useState(false);
  const [iosInstall, setIosInstall] = useState(false);
  const [installEvent, setInstallEvent] = useState<InstallEvent>();
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const updateNetwork = () => setOffline(!navigator.onLine);
    const updateInstall = () => {
      if (!isStandalone()) setInstallEvent(window.visioballInstallPrompt);
    };
    const installed = () => {
      delete window.visioballInstallPrompt;
      setInstallEvent(undefined);
      setIosInstall(false);
    };
    updateNetwork();
    updateInstall();
    setIosInstall(!isStandalone() && isIosSafari());
    window.addEventListener('online', updateNetwork);
    window.addEventListener('offline', updateNetwork);
    window.addEventListener('visioball-install-ready', updateInstall);
    window.addEventListener('appinstalled', installed);
    return () => {
      window.removeEventListener('online', updateNetwork);
      window.removeEventListener('offline', updateNetwork);
      window.removeEventListener('visioball-install-ready', updateInstall);
      window.removeEventListener('appinstalled', installed);
    };
  }, []);

  async function install() {
    if (!installEvent) return;
    try {
      await installEvent.prompt();
      await installEvent.userChoice;
      delete window.visioballInstallPrompt;
      setInstallEvent(undefined);
      setDismissed(true);
    } catch (reason) {
      console.error('Installation prompt failed:', reason);
      setError(t('pwaInstallError'));
    }
  }

  return (
    <>
      {offline && (
        <View accessibilityLiveRegion="polite" style={styles.offline}>
          <Text style={styles.offlineText}>{t('pwaOffline')}</Text>
        </View>
      )}
      <Modal transparent visible={!dismissed && (iosInstall || !!installEvent)} onRequestClose={() => setDismissed(true)} animationType="fade">
        <View style={styles.backdrop}>
          <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.borderAccent }]}>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{t('pwaInstallTitle')}</Text>
            <Text style={[styles.description, { color: theme.textMuted }]}>
              {iosInstall ? t('pwaIosInstructions') : t('pwaInstallDescription')}
            </Text>
            {iosInstall && <Text style={[styles.description, { color: theme.textMuted }]}>{t('pwaIosBluetooth')}</Text>}
            {!!error && <Text accessibilityRole="alert" style={{ color: theme.danger }}>{error}</Text>}
            {!iosInstall && (
              <Pressable accessibilityRole="button" onPress={() => void install()} style={[styles.button, { backgroundColor: theme.accentStrong }]}>
                <Text style={styles.buttonText}>{t('pwaInstallTitle')}</Text>
              </Pressable>
            )}
            <Pressable accessibilityRole="button" onPress={() => setDismissed(true)} style={styles.button}>
              <Text style={{ color: theme.textMuted }}>{t('pwaLater')}</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  offline: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10, padding: 8, backgroundColor: '#923447', alignItems: 'center' },
  offlineText: { color: '#fff', fontWeight: '700' },
  backdrop: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.65)' },
  card: { width: '100%', maxWidth: 420, alignSelf: 'center', padding: 24, borderRadius: 20, borderWidth: 1, gap: 16 },
  title: { fontSize: 22, fontWeight: '800' },
  description: { fontSize: 15, lineHeight: 22 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, padding: 10 },
  buttonText: { color: '#fff', fontWeight: '700' },
});
