import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { colors } from '../../theme/tokens';

const AnimatedPath = Animated.createAnimatedComponent(Path);
const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export type SplashMotion = 'full' | 'reduced';

const CX = 80;
const CY = 80;
const TILE = 21;
const HEX_R = 19.4;
const HEX_D = TILE * Math.sqrt(3);
const RING_R = 68;
const RING_LENGTH = 2 * Math.PI * RING_R;
const RING_DRAW = RING_LENGTH * 0.84;

function hexPath(cx: number, cy: number, radius: number) {
  const points = Array.from({ length: 6 }, (_, index) => {
    const angle = (Math.PI / 3) * index - Math.PI / 2;
    const x = cx + radius * Math.cos(angle);
    const y = cy + radius * Math.sin(angle);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return `M ${points.join(' L ')} Z`;
}

const CENTER_PATH = hexPath(CX, CY, HEX_R);

const OUTER_CELLS = Array.from({ length: 6 }, (_, index) => {
  const angle = (Math.PI / 3) * index;
  return {
    d: hexPath(CX + HEX_D * Math.cos(angle), CY + HEX_D * Math.sin(angle), HEX_R),
    delay: 220 + index * 70,
  };
});

const SEATS = [-8, 0, 8].map((offset, index) => ({
  cx: CX + offset,
  delay: 700 + index * 120,
}));

function HexCell({
  d,
  delay,
  motion,
  fill,
  stroke,
  strokeWidth,
}: {
  d: string;
  delay: number;
  motion: SplashMotion;
  fill: string;
  stroke: string;
  strokeWidth: number;
}) {
  const opacity = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      opacity.value = 1;
      return;
    }
    opacity.value = withDelay(
      delay,
      withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) })
    );
    return () => cancelAnimation(opacity);
  }, [delay, motion, opacity]);

  const animatedProps = useAnimatedProps(() => ({
    opacity: opacity.value,
  }));

  return (
    <AnimatedPath
      d={d}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinejoin="round"
      animatedProps={animatedProps}
    />
  );
}

function Seat({ cx, delay, motion }: { cx: number; delay: number; motion: SplashMotion }) {
  const opacity = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      opacity.value = 1;
      return;
    }
    opacity.value = withDelay(delay, withSpring(1, { damping: 11, stiffness: 180, mass: 0.6 }));
    return () => cancelAnimation(opacity);
  }, [delay, motion, opacity]);

  const animatedProps = useAnimatedProps(() => ({
    opacity: opacity.value,
  }));

  return <AnimatedCircle cx={cx} cy={CY} r={2.35} fill={colors.pine} animatedProps={animatedProps} />;
}

function Ripple({ delay, motion, size }: { delay: number; motion: SplashMotion; size: number }) {
  const progress = useSharedValue(motion === 'reduced' ? 1 : 0);

  useEffect(() => {
    if (motion === 'reduced') {
      progress.value = 1;
      return;
    }
    progress.value = withDelay(
      delay,
      withTiming(1, { duration: 900, easing: Easing.out(Easing.cubic) })
    );
    return () => cancelAnimation(progress);
  }, [delay, motion, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: (1 - progress.value) * 0.55,
    transform: [{ scale: 0.72 + progress.value * 0.55 }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ripple,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
        },
        style,
      ]}
    />
  );
}

export function HiveMark({ motion, size = 232 }: { motion: SplashMotion; size?: number }) {
  const settle = useSharedValue(motion === 'reduced' ? 1 : 0);
  const ring = useSharedValue(motion === 'reduced' ? 0 : RING_DRAW);

  useEffect(() => {
    if (motion === 'reduced') {
      settle.value = 1;
      ring.value = 0;
      return;
    }

    settle.value = withDelay(40, withSpring(1, { damping: 12, stiffness: 110, mass: 0.8 }));
    ring.value = withDelay(
      80,
      withTiming(0, { duration: 1080, easing: Easing.out(Easing.cubic) })
    );

    return () => {
      cancelAnimation(settle);
      cancelAnimation(ring);
    };
  }, [motion, ring, settle]);

  const markStyle = useAnimatedStyle(() => ({
    transform: [
      { scale: 0.86 + settle.value * 0.14 },
      { rotate: `${(1 - settle.value) * -7}deg` },
    ],
  }));

  const ringProps = useAnimatedProps(() => ({
    strokeDashoffset: ring.value,
  }));

  return (
    <View
      style={[styles.wrap, { width: size, height: size }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Ripple motion={motion} delay={520} size={size * 0.7} />
      <Ripple motion={motion} delay={820} size={size * 0.7} />
      <Animated.View style={markStyle}>
        <Svg width={size} height={size} viewBox="0 0 160 160">
          <AnimatedCircle
            cx={CX}
            cy={CY}
            r={RING_R}
            stroke={colors.background}
            strokeOpacity={0.55}
            strokeWidth={1.15}
            fill="none"
            strokeDasharray={`${RING_DRAW} ${RING_LENGTH}`}
            strokeLinecap="round"
            animatedProps={ringProps}
          />
          {OUTER_CELLS.map((cell) => (
            <HexCell
              key={cell.d}
              d={cell.d}
              delay={cell.delay}
              motion={motion}
              fill="none"
              stroke={colors.background}
              strokeWidth={1.35}
            />
          ))}
          <HexCell
            d={CENTER_PATH}
            delay={500}
            motion={motion}
            fill={colors.lime}
            stroke="none"
            strokeWidth={0}
          />
          {SEATS.map((seat) => (
            <Seat key={seat.cx} cx={seat.cx} delay={seat.delay} motion={motion} />
          ))}
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  ripple: {
    position: 'absolute',
    borderWidth: 1.5,
    borderColor: colors.lime,
  },
});
