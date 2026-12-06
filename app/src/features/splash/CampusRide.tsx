import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { colors, typography } from '../../theme/tokens';

export type SplashMotion = 'full' | 'reduced';

const CAB_W = 42;
const CAB_H = 24;
const ROAD_TOP = 102;
const ROAD_HEIGHT = 16;
const CITY_GAP = 86;
const DRIVE_MS = 1700;

function CabGlyph() {
  return (
    <View style={styles.cab}>
      <View style={styles.cabRoof} />
      <View style={styles.cabBody}>
        <View style={styles.cabWindow} />
        <View style={styles.cabWindow} />
      </View>
      <View style={styles.cabNose}>
        <View style={styles.headlight} />
      </View>
      <View style={[styles.wheel, styles.wheelRear]} />
      <View style={[styles.wheel, styles.wheelFront]} />
    </View>
  );
}

export function CampusRide({ motion }: { motion: SplashMotion }) {
  const sceneWidth = useSharedValue(280);
  const drive = useSharedValue(motion === 'reduced' ? 1 : 0);
  const cabOpacity = useSharedValue(motion === 'reduced' ? 1 : 0);
  const sceneOpacity = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      sceneOpacity.value = 1;
      cabOpacity.value = 1;
      drive.value = 1;
      return;
    }

    sceneOpacity.value = withTiming(1, { duration: 520, easing: Easing.out(Easing.cubic) });
    cabOpacity.value = withDelay(280, withTiming(1, { duration: 280 }));
    drive.value = withDelay(
      360,
      withTiming(1, { duration: DRIVE_MS, easing: Easing.inOut(Easing.cubic) })
    );

    return () => {
      cancelAnimation(sceneOpacity);
      cancelAnimation(cabOpacity);
      cancelAnimation(drive);
    };
  }, [cabOpacity, drive, motion, sceneOpacity]);

  const sceneStyle = useAnimatedStyle(() => ({
    opacity: sceneOpacity.value,
  }));

  const cabStyle = useAnimatedStyle(() => {
    const start = -CAB_W * 0.35;
    const end = Math.max(start + 24, sceneWidth.value - CITY_GAP - CAB_W);
    return {
      opacity: cabOpacity.value,
      left: start + (end - start) * drive.value,
      top: ROAD_TOP + ROAD_HEIGHT / 2 - CAB_H / 2,
    };
  });

  return (
    <Animated.View
      style={[styles.scene, sceneStyle]}
      accessibilityLabel="Cab driving across campus toward the city"
      onLayout={(event) => {
        sceneWidth.value = event.nativeEvent.layout.width;
      }}
    >
      <View style={styles.campusRow}>
        <View style={styles.academic}>
          <View style={styles.windows}>
            <View style={styles.window} />
            <View style={styles.window} />
            <View style={styles.window} />
            <View style={styles.window} />
          </View>
        </View>
        <View style={styles.treeLeft} />
        <View style={styles.hostel}>
          <Text style={styles.hostelName} maxFontSizeMultiplier={1.15}>
            Hostel
          </Text>
        </View>
      </View>
      <View style={styles.treeRight} />
      <View style={styles.road} />
      <View style={styles.pillarLeft} />
      <View style={styles.pillarRight} />
      <Text style={styles.gateLabel} maxFontSizeMultiplier={1.15}>
        Main Gate
      </Text>
      <View style={styles.citySign}>
        <Text style={styles.cityText} maxFontSizeMultiplier={1.15}>
          Gurugram
        </Text>
      </View>
      <Animated.View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[styles.cabSlot, cabStyle]}
      >
        <CabGlyph />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  scene: {
    width: '100%',
    height: 176,
    marginTop: 8,
  },
  campusRow: {
    position: 'absolute',
    top: 16,
    left: 12,
    right: 16,
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  academic: {
    flex: 1.3,
    height: 36,
    borderRadius: 8,
    backgroundColor: colors.background,
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  windows: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  window: {
    width: 8,
    height: 8,
    borderRadius: 2,
    backgroundColor: colors.pine,
  },
  hostel: {
    flex: 1,
    height: 34,
    marginLeft: 10,
    borderRadius: 8,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostelName: {
    fontFamily: typography.caption.fontFamily,
    fontSize: 12,
    color: colors.pine,
  },
  treeLeft: {
    width: 12,
    height: 12,
    borderRadius: 6,
    marginLeft: 10,
    marginBottom: 4,
    backgroundColor: '#3C7A68',
  },
  treeRight: {
    position: 'absolute',
    top: 28,
    right: 18,
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#3C7A68',
  },
  road: {
    position: 'absolute',
    left: 0,
    right: CITY_GAP - 8,
    top: ROAD_TOP,
    height: ROAD_HEIGHT,
    borderRadius: ROAD_HEIGHT / 2,
    backgroundColor: colors.lime,
  },
  pillarLeft: {
    position: 'absolute',
    top: ROAD_TOP - 8,
    left: 18,
    width: 7,
    height: 32,
    borderRadius: 2,
    backgroundColor: colors.background,
  },
  pillarRight: {
    position: 'absolute',
    top: ROAD_TOP - 8,
    left: 36,
    width: 7,
    height: 32,
    borderRadius: 2,
    backgroundColor: colors.background,
  },
  gateLabel: {
    position: 'absolute',
    left: 8,
    top: ROAD_TOP + ROAD_HEIGHT + 10,
    fontFamily: typography.caption.fontFamily,
    fontSize: 12,
    color: 'rgba(244, 243, 237, 0.82)',
  },
  citySign: {
    position: 'absolute',
    right: 0,
    top: ROAD_TOP - 6,
    backgroundColor: colors.background,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  cityText: {
    fontFamily: typography.caption.fontFamily,
    fontSize: 11,
    color: colors.pine,
  },
  cabSlot: {
    position: 'absolute',
    width: CAB_W,
    height: CAB_H,
    zIndex: 4,
  },
  cab: {
    width: CAB_W,
    height: CAB_H,
  },
  cabRoof: {
    position: 'absolute',
    top: 1,
    left: 9,
    width: 18,
    height: 8,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 5,
    backgroundColor: colors.background,
  },
  cabBody: {
    position: 'absolute',
    top: 7,
    left: 1,
    width: 34,
    height: 10,
    borderRadius: 4,
    backgroundColor: colors.background,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingRight: 6,
    gap: 2,
  },
  cabWindow: {
    width: 5,
    height: 5,
    borderRadius: 1,
    backgroundColor: colors.pine,
  },
  cabNose: {
    position: 'absolute',
    top: 8,
    left: 32,
    width: 8,
    height: 8,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: colors.pine,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  headlight: {
    width: 2,
    height: 3,
    borderRadius: 1,
    backgroundColor: colors.lime,
    marginRight: 1,
  },
  wheel: {
    position: 'absolute',
    top: 14,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.pine,
    borderWidth: 1.5,
    borderColor: colors.background,
  },
  wheelRear: {
    left: 6,
  },
  wheelFront: {
    left: 24,
  },
});
