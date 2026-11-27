import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { usePlayerState } from '@/src/context/PlayerContext';
import { useTheme } from '@/src/context/ThemeContext';
import { useBluetoothSession } from '@/src/hooks/useBluetoothSession';
import { getWebBluetoothAvailability } from '@/src/services/bluetoothService';
import { defaultGameApiUrl, fetchGames, ServerGame, startGame } from '@/src/services/gameService';

export default function GamesScreen() {
  const router = useRouter();
  const { theme } = useTheme();
  const { isConnected, canSendCommands } = useBluetoothSession();
  const { setModeIndex, setVolume, setIsPlaying } = usePlayerState();
  const initialApiUrl = process.env.EXPO_PUBLIC_GAME_API_URL || 'http://localhost:8082';
  const [apiUrl, setApiUrl] = useState(initialApiUrl);
  const [games, setGames] = useState<ServerGame[]>([]);
  const [loading, setLoading] = useState(true);
  const [serverAvailable, setServerAvailable] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [reload, setReload] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState(initialApiUrl);
  const [webBluetoothError, setWebBluetoothError] = useState<string | null>(null);
  const selectedGame = games.find(game => game.id === selectedId);
  const canStart = isConnected && canSendCommands && Boolean(selectedGame) && !starting && !loading;

  useEffect(() => {
    const url = defaultGameApiUrl();
    setApiUrl(url);
    setLoadedUrl(url);
    const availability = Platform.OS === 'web' ? getWebBluetoothAvailability() : 'supported';
    setWebBluetoothError(availability === 'insecure'
      ? 'Bluetooth vereist HTTPS of een browser die Bluetooth op deze pagina beschikbaar stelt.'
      : availability === 'unsupported' ? 'Deze browser biedt geen Web Bluetooth API aan.' : null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setGames([]);
    setSelectedId(null);
    fetchGames(loadedUrl).then(result => {
      if (!cancelled) {
        setGames(result);
        setServerAvailable(true);
      }
    }).catch(reason => {
      if (!cancelled) {
        setServerAvailable(false);
        setError(reason instanceof Error ? reason.message : 'Spellen laden mislukt.');
      }
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [loadedUrl, reload]);

  async function play() {
    if (!canStart || !selectedGame) return;
    setStarting(true);
    setError(null);
    setActiveId(null);
    try {
      const index = await startGame(selectedGame);
      setModeIndex(index);
      setVolume(selectedGame.definition.volume);
      setIsPlaying(true);
      setActiveId(selectedGame.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Spel starten mislukt.');
    } finally {
      setStarting(false);
    }
  }

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.bgDeep }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Pressable accessibilityLabel="Terug" onPress={() => router.canGoBack() ? router.back() : router.replace('/control')} style={styles.iconButton}>
            <Ionicons name="arrow-back" size={24} color={theme.text} />
          </Pressable>
          <Text style={[styles.heading, { color: theme.text }]}>Spellen</Text>
        </View>
        <View style={styles.serverStatusRow}>
          <Text style={[styles.label, { color: theme.textMuted }]}>Server</Text>
          <View style={styles.serverStatus} accessibilityLiveRegion="polite">
            <Ionicons
              name={loading ? 'sync' : serverAvailable ? 'checkmark-circle' : 'close-circle'}
              size={16}
              color={loading ? theme.textMuted : serverAvailable ? '#36B37E' : '#E24A4A'}
            />
            <Text style={[styles.serverStatusText, { color: loading ? theme.textMuted : serverAvailable ? '#36B37E' : '#E24A4A' }]}>
              {loading ? 'Verbinden...' : serverAvailable ? 'Beschikbaar' : 'Niet beschikbaar'}
            </Text>
          </View>
        </View>
        <View style={styles.serverRow}>
          <TextInput accessibilityLabel="Serveradres" value={apiUrl} onChangeText={setApiUrl} autoCapitalize="none" autoCorrect={false}
            keyboardType="url" editable={!starting} onSubmitEditing={() => { setLoadedUrl(apiUrl); setReload(value => value + 1); }}
            style={[styles.input, { color: theme.text, borderColor: theme.textMuted }]} />
          <Pressable accessibilityLabel="Spellen vernieuwen" disabled={starting} onPress={() => { setLoadedUrl(apiUrl); setReload(value => value + 1); }} style={styles.iconButton}>
            <Ionicons name="refresh" size={24} color={theme.accent} />
          </Pressable>
        </View>
        {loading && <ActivityIndicator accessibilityLabel="Spellen laden" color={theme.accent} style={styles.loading} />}
        {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        {!loading && !error && games.length === 0 && <Text style={{ color: theme.textMuted }}>Geen spellen beschikbaar.</Text>}
        {games.map(game => {
          const { color } = game.definition.light;
          const swatch = `rgb(${color.r}, ${color.g}, ${color.b})`;
          const selected = selectedId === game.id;
          return (
            <Pressable key={game.id} accessibilityRole="radio" accessibilityState={{ checked: selected }} aria-checked={selected} disabled={starting}
              onPress={() => setSelectedId(game.id)} style={[styles.game, { borderColor: selected ? theme.accent : theme.textMuted }]}>
              <View style={[styles.swatch, { backgroundColor: swatch }]} />
              <Ionicons name={game.definition.audioType === 'wav' ? 'pulse' : 'musical-notes'} size={32} color={theme.text} />
              <View style={styles.gameText}>
                <Text style={[styles.title, { color: theme.text }]}>{game.title}</Text>
                <Text style={[styles.subtitle, { color: theme.textMuted }]}>{game.definition.audioType === 'wav' ? 'WAV' : 'Music Box'}</Text>
                {activeId === game.id && isConnected && <Text style={{ color: theme.accent }}>Actief</Text>}
              </View>
              <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={24} color={selected ? theme.accent : theme.textMuted} />
            </Pressable>
          );
        })}
        {webBluetoothError && !isConnected ? <Text style={styles.error}>{webBluetoothError}</Text> : !isConnected && (
          <Pressable onPress={() => router.push('/scan')} style={[styles.button, { borderColor: theme.accent }]}>
            <Ionicons name="bluetooth" size={20} color={theme.accent} /><Text style={[styles.buttonText, { color: theme.accent }]}>Verbind bal</Text>
          </Pressable>
        )}
        <Pressable accessibilityRole="button" disabled={!canStart} onPress={() => void play()}
          style={[styles.button, { backgroundColor: theme.accent, opacity: canStart ? 1 : 0.45 }]}>
          {starting ? <ActivityIndicator color={theme.bgDeep} /> : <Ionicons name="play" size={20} color={theme.bgDeep} />}
          <Text style={[styles.buttonText, { color: theme.bgDeep }]}>{starting ? 'Starten...' : 'Start spel'}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', padding: 20, gap: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heading: { fontSize: 26, fontWeight: '700', flexShrink: 1 },
  label: { fontSize: 14 },
  serverStatusRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  serverStatus: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  serverStatusText: { fontSize: 14, fontWeight: '600' },
  serverRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  input: { flex: 1, minWidth: 0, height: 44, paddingHorizontal: 12, borderWidth: 1, borderRadius: 6, fontSize: 14 },
  loading: { marginVertical: 24 },
  error: { color: '#E24A4A', fontSize: 14 },
  game: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderWidth: 1, borderRadius: 8, minHeight: 96 },
  swatch: { width: 8, height: 56, borderRadius: 4 },
  gameText: { flex: 1, minWidth: 0, gap: 6 },
  title: { fontSize: 18, fontWeight: '600', flexShrink: 1 },
  subtitle: { fontSize: 14 },
  button: { minHeight: 48, padding: 12, borderWidth: 1, borderColor: 'transparent', borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  buttonText: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
});