/**
 * src/app/index.tsx — verbinding, live data en de game-editor
 */

import React, { useState } from 'react';
import { View, Text, Button, StyleSheet, TextInput, SafeAreaView, ScrollView } from 'react-native';
import { useBle } from '../ble/useBle';
import { GameEditor } from '../components/game-editor';

export default function HomeScreen() {
  const { state, lastData, error, gameProgress, connect, disconnect, sendCommand, sendGame } =
    useBle();
  const [command, setCommand] = useState('');
  const connected = state === 'connected';

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Bal besturen</Text>

        <Text style={styles.label}>Status:</Text>
        <Text style={styles.value}>{state}</Text>

        {error && <Text style={styles.error}>Fout: {error}</Text>}

        <View style={styles.buttonRow}>
          <Button
            title="Verbind"
            onPress={() => connect()}
            disabled={state === 'connecting' || state === 'scanning' || connected}
          />
          <Button title="Verbreek" onPress={() => disconnect()} disabled={!connected} />
        </View>

        <Text style={styles.label}>Laatst ontvangen data van de bal:</Text>
        <Text style={styles.value}>{lastData ?? '(nog niets ontvangen)'}</Text>

        <GameEditor canSend={connected} sending={gameProgress !== null} onSend={sendGame} />

        {gameProgress && (
          <Text style={styles.value}>
            Versturen... {gameProgress.sent} / {gameProgress.total} bytes
          </Text>
        )}

        <Text style={styles.sectionTitle}>Los commando (test)</Text>
        <TextInput
          style={styles.input}
          value={command}
          onChangeText={setCommand}
          placeholder="bv. LED_ON"
          autoCapitalize="characters"
        />
        <Button
          title="Verstuur commando"
          onPress={() => sendCommand(command)}
          disabled={!connected || command.length === 0}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 20, paddingBottom: 120 },
  title: { fontSize: 24, fontWeight: 'bold', marginBottom: 8 },
  sectionTitle: { fontSize: 20, fontWeight: 'bold', marginTop: 24, marginBottom: 8 },
  label: { fontSize: 14, color: '#666', marginTop: 12 },
  value: { fontSize: 16, fontWeight: '600', marginTop: 4 },
  error: { color: 'red', marginTop: 8 },
  buttonRow: { flexDirection: 'row', justifyContent: 'space-between', marginVertical: 16 },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 6,
    padding: 10,
    marginVertical: 8,
  },
});