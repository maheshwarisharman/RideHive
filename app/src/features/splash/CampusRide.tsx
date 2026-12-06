import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedProps,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { colors } from '../../theme/tokens';

export type SplashMotion = 'full' | 'reduced';

const LINE = 'rgba(244, 243, 237, 0.92)';
const LINE_SOFT = 'rgba(244, 243, 237, 0.4)';
const STROKE = 1.25;
const ROAD_START = 16;
const ROAD_END = 324;
const GROUND_Y = 224;
const CAB_LENGTH = 114;
const WHEEL_BOTTOM = 37;

const AnimatedG = Animated.createAnimatedComponent(G);

const stroke = {
  fill: 'none' as const,
  stroke: LINE,
  strokeWidth: STROKE,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const cabStroke = {
  fill: 'none' as const,
  stroke: colors.lime,
  strokeWidth: STROKE,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function Skyline() {
  return (
    <>
      <Line x1="36" y1="78" x2="58" y2="78" stroke={LINE_SOFT} strokeWidth={STROKE} strokeLinecap="round" />
      <Line x1="286" y1="96" x2="308" y2="96" stroke={LINE_SOFT} strokeWidth={STROKE} strokeLinecap="round" />

      <Rect x="34" y="140" width="52" height="84" rx="1" {...stroke} />
      <Path d="M50 224 V192 Q60 180 70 192 V224" {...stroke} />

      <Rect x="102" y="84" width="62" height="140" {...stroke} />
      <Rect x="114" y="102" width="14" height="18" {...stroke} />
      <Rect x="136" y="102" width="14" height="18" {...stroke} />
      <Rect x="114" y="132" width="14" height="18" {...stroke} />
      <Rect x="136" y="132" width="14" height="18" {...stroke} />

      <Path d="M184 146 L220 112 L256 146 V224 H184 Z" {...stroke} />
      <Rect x="206" y="178" width="18" height="46" {...stroke} />

      <Line x1="300" y1="224" x2="300" y2="186" {...stroke} />
      <Circle cx="300" cy="172" r="14" {...stroke} />

      <Line x1={ROAD_START} y1={GROUND_Y} x2={ROAD_END} y2={GROUND_Y} {...stroke} />
    </>
  );
}

function Cab() {
  return (
    <>
      <Path
        d="M2 26 L2 20 L12 16 L26 15 L38 5 H72 L86 15 L100 18 L110 24 L112 26 L100 26 L76 26 L38 26 L14 26 Z"
        {...cabStroke}
      />
      <Path d="M44 14 L52 8 H66 L74 14" {...cabStroke} />
      <Circle cx="24" cy="30" r="7" {...cabStroke} />
      <Circle cx="24" cy="30" r="2" {...cabStroke} />
      <Circle cx="88" cy="30" r="7" {...cabStroke} />
      <Circle cx="88" cy="30" r="2" {...cabStroke} />
    </>
  );
}

export function CampusRide({ motion }: { motion: SplashMotion }) {
  const drive = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      drive.value = 1;
      return;
    }

    drive.value = withDelay(
      400,
      withTiming(1, { duration: 2600, easing: Easing.inOut(Easing.cubic) })
    );

    return () => cancelAnimation(drive);
  }, [drive, motion]);

  const cabProps = useAnimatedProps(() => {
    const start = ROAD_START - 8;
    const end = ROAD_END - CAB_LENGTH;
    const x = start + (end - start) * drive.value;
    return {
      transform: [{ translateX: x }, { translateY: GROUND_Y - WHEEL_BOTTOM }],
    };
  });

  return (
    <View
      style={styles.scene}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width="100%" height="100%" viewBox="0 0 340 250" preserveAspectRatio="xMidYMid meet">
        <Skyline />
        <AnimatedG animatedProps={cabProps}>
          <Cab />
        </AnimatedG>
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  scene: {
    width: '100%',
    height: 260,
  },
});
