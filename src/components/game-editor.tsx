/**
 * src/components/game-editor.tsx
 *
 * Game-editor: stel per stap het licht- en geluidseffect in met knoppen,
 * en vul alleen de velden in die bij dat effect horen.
 * Gebruikt geen extra libraries, dus er is geen nieuwe native build nodig.
 */

import React, { useMemo, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet } from 'react-native';
import { Game, GameStep, LightEffect, SoundEffect, SynthSound } from '../ble/gameTypes';

type Waveform = SynthSound['waveform'];

interface StepDraft {
  key: string;
  durationMs: string;
  lightEffect: LightEffect | 'none';
  color: string;
  topColor: string;
  bottomColor: string;
  soundEffect: SoundEffect | 'none';
  frequencyHz: string;
  note: string;
  waveform: Waveform;
  preset: string;
  trackId: string;
}

const COLORS = ['#FF0000', '#FF8000', '#FFFF00', '#00FF00', '#00FFFF', '#0000FF', '#FF00FF', '#FFFFFF'];
const WAVEFORMS: Waveform[] = ['sine', 'square', 'saw', 'triangle'];

let keyCounter = 0;
function newStep(): StepDraft {
  keyCounter += 1;
  return {
    key: `step-${Date.now()}-${keyCounter}`,
    durationMs: '1000',
    lightEffect: LightEffect.Solid,
    color: '#FF0000',
    topColor: '#0000FF',
    bottomColor: '#00FF00',
    soundEffect: 'none',
    frequencyHz: '440',
    note: 'C4',
    waveform: 'sine',
    preset: '0',
    trackId: '',
  };
}

// Zet de invoer van het scherm om naar een Game volgens gameTypes.ts
function buildGame(name: string, drafts: StepDraft[]): { game?: Game; errors: string[] } {
  const errors: string[] = [];
  if (name.trim().length === 0) errors.push('Geef de game een naam.');
  if (drafts.length === 0) errors.push('Voeg minstens één stap toe.');

  const steps: GameStep[] = drafts.map((d, i) => {
    const nr = i + 1;
    const duration = parseInt(d.durationMs, 10);
    if (!Number.isFinite(duration) || duration <= 0) {
      errors.push(`Stap ${nr}: duur moet een positief getal zijn.`);
    }

    const step: GameStep = { durationMs: Number.isFinite(duration) ? duration : 0 };

    if (d.lightEffect === LightEffect.Solid) {
      step.light = { effect: LightEffect.Solid, color: d.color };
    } else if (d.lightEffect === LightEffect.HorizontalSplit) {
      step.light = {
        effect: LightEffect.HorizontalSplit,
        topColor: d.topColor,
        bottomColor: d.bottomColor,
      };
    }

    switch (d.soundEffect) {
      case SoundEffect.Beep: {
        const freq = parseInt(d.frequencyHz, 10);
        if (!Number.isFinite(freq) || freq < 20 || freq > 20000) {
          errors.push(`Stap ${nr}: frequentie moet tussen 20 en 20000 Hz liggen.`);
        }
        step.sound = { effect: SoundEffect.Beep, frequencyHz: freq };
        break;
      }
      case SoundEffect.Synth:
        if (d.note.trim().length === 0) errors.push(`Stap ${nr}: vul een noot in (bv. C4).`);
        step.sound = { effect: SoundEffect.Synth, note: d.note.trim(), waveform: d.waveform };
        break;
      case SoundEffect.SoundFont: {
        const preset = parseInt(d.preset, 10);
        if (!Number.isFinite(preset) || preset < 0) {
          errors.push(`Stap ${nr}: preset moet 0 of hoger zijn.`);
        }
        if (d.note.trim().length === 0) errors.push(`Stap ${nr}: vul een noot in (bv. C4).`);
        step.sound = { effect: SoundEffect.SoundFont, preset, note: d.note.trim() };
        break;
      }
      case SoundEffect.SpotiFyle:
        if (d.trackId.trim().length === 0) errors.push(`Stap ${nr}: vul een track-ID in.`);
        step.sound = { effect: SoundEffect.SpotiFyle, trackId: d.trackId.trim() };
        break;
      default:
        break;
    }

    if (!step.light && !step.sound) {
      errors.push(`Stap ${nr}: kies minstens een licht- of geluidseffect.`);
    }
    return step;
  });

  if (errors.length > 0) return { errors };

  return {
    game: { id: `game-${Date.now()}`, name: name.trim(), steps },
    errors,
  };
}

// ---------- Kleine bouwstenen ----------

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.chip, selected && styles.chipSelected]}>
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <View style={styles.row}>
      {COLORS.map((c) => (
        <Pressable
          key={c}
          onPress={() => onChange(c)}
          style={[styles.swatch, { backgroundColor: c }, value === c && styles.swatchSelected]}
        />
      ))}
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  numeric,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  numeric?: boolean;
  placeholder?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        onChangeText={onChange}
        keyboardType={numeric ? 'number-pad' : 'default'}
        placeholder={placeholder}
        autoCapitalize="none"
      />
    </View>
  );
}

// ---------- De editor ----------

interface GameEditorProps {
  canSend: boolean;
  sending: boolean;
  onSend: (game: Game) => void;
}

export function GameEditor({ canSend, sending, onSend }: GameEditorProps) {
  const [name, setName] = useState('Mijn game');
  const [steps, setSteps] = useState<StepDraft[]>([newStep()]);
  const [showJson, setShowJson] = useState(false);

  const result = useMemo(() => buildGame(name, steps), [name, steps]);

  const updateStep = (key: string, changes: Partial<StepDraft>) =>
    setSteps((prev) => prev.map((s) => (s.key === key ? { ...s, ...changes } : s)));

  const removeStep = (key: string) => setSteps((prev) => prev.filter((s) => s.key !== key));

  const moveStep = (index: number, direction: -1 | 1) =>
    setSteps((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });

  return (
    <View>
      <Text style={styles.sectionTitle}>Geluid en licht</Text>
      <Field label="Naam van de configuratie" value={name} onChange={setName} />

      {steps.map((s, index) => (
        <View key={s.key} style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>Stap {index + 1}</Text>
            <View style={styles.row}>
              <Chip label="↑" selected={false} onPress={() => moveStep(index, -1)} />
              <Chip label="↓" selected={false} onPress={() => moveStep(index, 1)} />
              <Chip label="Verwijder" selected={false} onPress={() => removeStep(s.key)} />
            </View>
          </View>

          <Field
            label="Duur (ms)"
            value={s.durationMs}
            onChange={(v) => updateStep(s.key, { durationMs: v })}
            numeric
          />

          <Text style={styles.fieldLabel}>Lichteffect</Text>
          <View style={styles.row}>
            <Chip label="Geen" selected={s.lightEffect === 'none'} onPress={() => updateStep(s.key, { lightEffect: 'none' })} />
            <Chip
              label="Solid"
              selected={s.lightEffect === LightEffect.Solid}
              onPress={() => updateStep(s.key, { lightEffect: LightEffect.Solid })}
            />
            <Chip
              label="HorizontalSplit"
              selected={s.lightEffect === LightEffect.HorizontalSplit}
              onPress={() => updateStep(s.key, { lightEffect: LightEffect.HorizontalSplit })}
            />
          </View>

          {s.lightEffect === LightEffect.Solid && (
            <>
              <Text style={styles.fieldLabel}>Kleur</Text>
              <ColorPicker value={s.color} onChange={(c) => updateStep(s.key, { color: c })} />
            </>
          )}
          {s.lightEffect === LightEffect.HorizontalSplit && (
            <>
              <Text style={styles.fieldLabel}>Kleur boven</Text>
              <ColorPicker value={s.topColor} onChange={(c) => updateStep(s.key, { topColor: c })} />
              <Text style={styles.fieldLabel}>Kleur onder</Text>
              <ColorPicker value={s.bottomColor} onChange={(c) => updateStep(s.key, { bottomColor: c })} />
            </>
          )}

          <Text style={styles.fieldLabel}>Geluidseffect</Text>
          <View style={styles.row}>
            <Chip label="Geen" selected={s.soundEffect === 'none'} onPress={() => updateStep(s.key, { soundEffect: 'none' })} />
            {Object.values(SoundEffect).map((effect) => (
              <Chip
                key={effect}
                label={effect}
                selected={s.soundEffect === effect}
                onPress={() => updateStep(s.key, { soundEffect: effect })}
              />
            ))}
          </View>

          {s.soundEffect === SoundEffect.Beep && (
            <Field
              label="Frequentie (Hz)"
              value={s.frequencyHz}
              onChange={(v) => updateStep(s.key, { frequencyHz: v })}
              numeric
            />
          )}
          {s.soundEffect === SoundEffect.Synth && (
            <>
              <Field label="Noot" value={s.note} onChange={(v) => updateStep(s.key, { note: v })} placeholder="bv. C4" />
              <Text style={styles.fieldLabel}>Golfvorm</Text>
              <View style={styles.row}>
                {WAVEFORMS.map((w) => (
                  <Chip key={w} label={w} selected={s.waveform === w} onPress={() => updateStep(s.key, { waveform: w })} />
                ))}
              </View>
            </>
          )}
          {s.soundEffect === SoundEffect.SoundFont && (
            <>
              <Field
                label="Preset (instrumentnummer)"
                value={s.preset}
                onChange={(v) => updateStep(s.key, { preset: v })}
                numeric
              />
              <Field label="Noot" value={s.note} onChange={(v) => updateStep(s.key, { note: v })} placeholder="bv. C4" />
            </>
          )}
          {s.soundEffect === SoundEffect.SpotiFyle && (
            <Field label="Track-ID" value={s.trackId} onChange={(v) => updateStep(s.key, { trackId: v })} />
          )}
        </View>
      ))}

      <Pressable style={styles.secondaryButton} onPress={() => setSteps((prev) => [...prev, newStep()])}>
        <Text style={styles.secondaryButtonText}>+ Stap toevoegen</Text>
      </Pressable>

      {result.errors.length > 0 && (
        <View style={styles.errorBox}>
          {result.errors.map((e) => (
            <Text key={e} style={styles.errorText}>
              • {e}
            </Text>
          ))}
        </View>
      )}

      <Pressable
        style={[styles.primaryButton, (!canSend || sending || !result.game) && styles.buttonDisabled]}
        disabled={!canSend || sending || !result.game}
        onPress={() => result.game && onSend(result.game)}
      >
        <Text style={styles.primaryButtonText}>{sending ? 'Versturen...' : 'Stuur configuratie naar bal'}</Text>
      </Pressable>
      {!canSend && <Text style={styles.hint}>Verbind eerst met de bal om te versturen.</Text>}

      <Pressable onPress={() => setShowJson((v) => !v)}>
        <Text style={styles.link}>{showJson ? 'Verberg JSON' : 'Toon JSON'}</Text>
      </Pressable>
      {showJson && result.game && (
        <Text style={styles.json}>{JSON.stringify(result.game, null, 2)}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 20, fontWeight: 'bold', marginTop: 24, marginBottom: 8 },
  card: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 10,
    padding: 12,
    marginTop: 12,
    backgroundColor: '#fafafa',
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardTitle: { fontSize: 16, fontWeight: 'bold' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginVertical: 4 },
  field: { marginTop: 8 },
  fieldLabel: { fontSize: 13, color: '#666', marginTop: 8 },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 4,
    backgroundColor: '#fff',
  },
  chip: {
    borderWidth: 1,
    borderColor: '#2196F3',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: '#fff',
  },
  chipSelected: { backgroundColor: '#2196F3' },
  chipText: { color: '#2196F3', fontSize: 13 },
  chipTextSelected: { color: '#fff' },
  swatch: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: '#999' },
  swatchSelected: { borderWidth: 3, borderColor: '#000' },
  secondaryButton: {
    marginTop: 12,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2196F3',
    alignItems: 'center',
  },
  secondaryButtonText: { color: '#2196F3', fontWeight: '600' },
  primaryButton: { marginTop: 16, padding: 14, borderRadius: 8, backgroundColor: '#2196F3', alignItems: 'center' },
  primaryButtonText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
  buttonDisabled: { backgroundColor: '#aaa' },
  hint: { color: '#666', marginTop: 6, textAlign: 'center' },
  errorBox: { marginTop: 12, padding: 10, borderRadius: 8, backgroundColor: '#fdecea' },
  errorText: { color: '#b00020' },
  link: { color: '#2196F3', marginTop: 16, textAlign: 'center' },
  json: { fontFamily: 'monospace', fontSize: 12, marginTop: 8, padding: 8, backgroundColor: '#eee' },
});
