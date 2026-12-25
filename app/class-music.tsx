/** Class music screen. Route: /class-music */

import React, { useCallback } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ClassMusic } from '@/components/music/ClassMusic';
import { SIGNAL } from '@/constants/colors';
import { LAYOUT, SPACING } from '@/constants/layout';
import { FONT_FAMILY, FONT_SIZE, FONT_WEIGHT } from '@/constants/typography';

export default function ClassMusicScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  // Opened from a link there is nothing to go back to.
  const handleBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingTop: insets.top }}>
      {Platform.OS !== 'web' && (
        <Pressable onPress={handleBack} accessibilityRole="button" style={styles.back}>
          <Text style={styles.backText}>← Library</Text>
        </Pressable>
      )}
      <ClassMusic onBack={handleBack} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: SIGNAL.paper },
  back: {
    minHeight: LAYOUT.minTapTarget,
    justifyContent: 'center',
    paddingHorizontal: SPACING.xl,
  },
  backText: {
    fontFamily: FONT_FAMILY.sans,
    fontSize: FONT_SIZE.bodyLarge,
    fontWeight: FONT_WEIGHT.semibold,
    color: SIGNAL.ink,
  },
});
