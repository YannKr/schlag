/** Class music, native: says where it is. The web version is ClassMusic.web.tsx. */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { SIGNAL } from '@/constants/colors';
import { SPACING } from '@/constants/layout';
import { FONT_FAMILY, FONT_SIZE, FONT_WEIGHT } from '@/constants/typography';

export function ClassMusic(_props: { onBack?: () => void }) {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Class music is on the web for now.</Text>
      <Text style={styles.body}>
        Open Schlag in a browser to make a track for your class. On this phone, your
        sequences run with beeps and voice as before.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: SPACING.xl, gap: SPACING.md },
  title: {
    fontFamily: FONT_FAMILY.sans,
    fontSize: FONT_SIZE.headingLarge,
    fontWeight: FONT_WEIGHT.heavy,
    color: SIGNAL.ink,
  },
  body: { fontFamily: FONT_FAMILY.sans, fontSize: FONT_SIZE.bodyLarge, color: SIGNAL.ink },
});
