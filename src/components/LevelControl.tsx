import { Ionicons } from '@expo/vector-icons';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ThemeColors, useTheme } from '@/src/context/ThemeContext';

import { FrequencySlider } from './FrequencySlider';

const TICKS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

function makeStyles(theme: ThemeColors) {
  return StyleSheet.create({
    header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    label: { color: theme.textSubtle, fontSize: 10, fontWeight: '800', letterSpacing: 2 },
    value: { color: theme.accent, fontSize: 12, fontWeight: '900' },
    controls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    slider: { flex: 1 },
    ticks: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
    tick: { alignItems: 'center', gap: 3 },
    dot: { width: 3, height: 5, borderRadius: 1.5, backgroundColor: theme.tickInactive },
    dotActive: { backgroundColor: theme.accent },
    tickText: { color: theme.tickLabel, fontSize: 8, fontWeight: '700' },
    tickTextActive: { color: theme.accent },
    disabled: { opacity: 0.45 },
  });
}

type Props = {
  label: string;
  buttonLabel: string;
  icon: keyof typeof Ionicons.glyphMap;
  value: number;
  valueKnown?: boolean;
  disabled: boolean;
  buttonDisabled?: boolean;
  onToggle: () => void;
  onValueChange: (value: number) => void;
  onSlidingComplete: (value: number) => void;
};

export function LevelControl({
  label, buttonLabel, icon, value, valueKnown = true, disabled, buttonDisabled = false, onToggle, onValueChange, onSlidingComplete,
}: Props) {
  const { theme } = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  return (
    <View>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{valueKnown ? `${value}%` : '--'}</Text>
      </View>
      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={buttonLabel}
          disabled={disabled || buttonDisabled}
          onPress={onToggle}
          style={[styles.button, (disabled || buttonDisabled) && styles.disabled]}
        >
          <Ionicons name={icon} size={24} color={theme.accent} />
        </Pressable>
        <View style={styles.slider}>
          <FrequencySlider
            minimumValue={0} maximumValue={100} step={1} value={value}
            disabled={disabled} onValueChange={onValueChange} onSlidingComplete={onSlidingComplete}
          />
          <View style={styles.ticks}>
            {TICKS.map(tick => (
              <View key={tick} style={styles.tick}>
                <View style={[styles.dot, valueKnown && value >= tick && styles.dotActive]} />
                {tick % 20 === 0 && (
                  <Text style={[styles.tickText, valueKnown && value >= tick && styles.tickTextActive]}>{tick}</Text>
                )}
              </View>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}
