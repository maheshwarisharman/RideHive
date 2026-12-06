import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useReducedMotion } from 'react-native-reanimated';
import { colors } from '../../theme/tokens';
import { SplashScreen, splashTiming } from './SplashScreen';

const SplashGateContext = createContext<() => void>(() => {});

export function useSplashGate() {
  return useContext(SplashGateContext);
}

export function SplashOverlay({
  children,
  minVisibleMs,
  exitMs = splashTiming.exitMs,
}: {
  children: React.ReactNode;
  minVisibleMs?: number;
  exitMs?: number;
}) {
  const reducedMotion = useReducedMotion();
  const [sessionReady, setSessionReady] = useState(false);
  const [minElapsed, setMinElapsed] = useState(false);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const ms =
      minVisibleMs ??
      (reducedMotion ? splashTiming.reducedMinVisibleMs : splashTiming.minVisibleMs);
    const timer = setTimeout(() => setMinElapsed(true), ms);
    return () => clearTimeout(timer);
  }, [minVisibleMs, reducedMotion]);

  const reportReady = useCallback(() => setSessionReady(true), []);
  const exiting = visible && sessionReady && minElapsed;

  return (
    <SplashGateContext.Provider value={reportReady}>
      <View style={styles.host}>
        <StatusBar style={visible ? 'light' : 'dark'} />
        {children}
        {visible ? (
          <SplashScreen
            exiting={exiting}
            exitMs={exitMs}
            onExited={() => setVisible(false)}
          />
        ) : null}
      </View>
    </SplashGateContext.Provider>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: colors.background,
  },
});
