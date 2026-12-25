/**
 * The Music choice of one workout: a button that shows what is on, and a
 * sheet with Off and the styles. Web only; the workout screen hides it
 * elsewhere.
 */

import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { SIGNAL } from '@/constants/colors';
import { LAYOUT, SPACING } from '@/constants/layout';
import { FONT_FAMILY, FONT_SIZE, FONT_WEIGHT } from '@/constants/typography';
import { STYLES } from '@/lib/music';
import type { StyleId } from '@/lib/music/types';
import { STYLE_NAMES } from './styleNames';

export interface WorkoutMusicButtonProps {
  style: StyleId | null;
  onChange: (style: StyleId | null) => void;
  /** Color of the text and border on the workout's background. */
  color: string;
}

export function WorkoutMusicButton({ style, onChange, color }: WorkoutMusicButtonProps) {
  const [open, setOpen] = useState(false);
  const current = style ? STYLE_NAMES[style] : 'Off';
  const choices: Array<{ id: StyleId | null; name: string }> = [
    { id: null, name: 'Off' },
    ...STYLES.map(({ id }) => ({ id, name: STYLE_NAMES[id] })),
  ];

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`Music: ${current}. Change`}
        style={({ pressed }) => [
          styles.button,
          { borderColor: color },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.buttonText, { color }]}>Music: {current}</Text>
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.layer}>
          <Pressable
            style={styles.backdrop}
            onPress={() => setOpen(false)}
            accessibilityLabel="Close music choices"
          />
          <View style={styles.sheet} accessibilityRole="radiogroup" accessibilityLabel="Music">
            <Text style={styles.title}>Music for this workout</Text>
            <View style={styles.choices}>
              {choices.map((choice) => {
                const selected = choice.id === style;
                return (
                  <Pressable
                    key={choice.name}
                    onPress={() => {
                      onChange(choice.id);
                      setOpen(false);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={choice.name}
                    style={({ pressed }) => [
                      styles.choice,
                      selected && styles.choiceSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={[styles.choiceText, selected && styles.choiceTextSelected]}>
                      {choice.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: LAYOUT.minTapTarget,
    justifyContent: 'center',
    alignSelf: 'center',
    paddingHorizontal: SPACING.lg,
    borderWidth: 1.5,
    borderRadius: LAYOUT.borderRadius,
  },
  buttonText: {
    fontFamily: FONT_FAMILY.sans,
    fontSize: FONT_SIZE.bodyLarge,
    fontWeight: FONT_WEIGHT.semibold,
  },
  pressed: { opacity: 0.65 },
  layer: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(20,20,22,0.6)' },
  sheet: {
    backgroundColor: SIGNAL.paper,
    padding: SPACING.xl,
    gap: SPACING.lg,
    width: '100%',
    maxWidth: LAYOUT.webMaxWidth,
    alignSelf: 'center',
  },
  title: {
    fontFamily: FONT_FAMILY.sans,
    fontSize: FONT_SIZE.headingMedium,
    fontWeight: FONT_WEIGHT.heavy,
    color: SIGNAL.ink,
  },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  choice: {
    minHeight: LAYOUT.minTapTarget,
    justifyContent: 'center',
    paddingHorizontal: SPACING.lg,
    borderWidth: 1.5,
    borderColor: SIGNAL.ink,
    borderRadius: LAYOUT.borderRadius,
  },
  choiceSelected: { backgroundColor: SIGNAL.ink },
  choiceText: {
    fontFamily: FONT_FAMILY.sans,
    fontSize: FONT_SIZE.bodyLarge,
    fontWeight: FONT_WEIGHT.semibold,
    color: SIGNAL.ink,
  },
  choiceTextSelected: { color: SIGNAL.paper },
});
