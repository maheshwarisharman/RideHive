import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SplashOverlay, useSplashGate } from '../SplashOverlay';
import { SplashScreen, campusGreeting } from '../SplashScreen';

const safeAreaMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function Probe() {
  const reportReady = useSplashGate();
  return <Text onPress={reportReady}>Mark ready</Text>;
}

function renderOverlay() {
  return render(
    <SafeAreaProvider initialMetrics={safeAreaMetrics}>
      <SplashOverlay minVisibleMs={80} exitMs={40}>
        <Probe />
      </SplashOverlay>
    </SafeAreaProvider>
  );
}

describe('campusGreeting', () => {
  it('follows the time of day', () => {
    expect(campusGreeting(new Date(2026, 0, 1, 8))).toBe('GOOD MORNING');
    expect(campusGreeting(new Date(2026, 0, 1, 14))).toBe('GOOD AFTERNOON');
    expect(campusGreeting(new Date(2026, 0, 1, 20))).toBe('GOOD EVENING');
  });
});

describe('SplashScreen', () => {
  it('introduces RideHive for BML Munjal University', async () => {
    await render(
      <SafeAreaProvider initialMetrics={safeAreaMetrics}>
        <SplashScreen />
      </SafeAreaProvider>
    );

    expect(screen.getByRole('header', { name: 'RideHive' })).toBeTruthy();
    expect(screen.getByText(campusGreeting(new Date()))).toBeTruthy();
    expect(screen.getByText('Pool a cab across campus.')).toBeTruthy();
    expect(screen.getByText('Hostel')).toBeTruthy();
    expect(screen.getByText('Main Gate')).toBeTruthy();
    expect(screen.getByText('Gurugram')).toBeTruthy();
    expect(screen.getByText('BML MUNJAL UNIVERSITY')).toBeTruthy();
  });

  it('holds until the intro is over and the session is ready', async () => {
    await renderOverlay();
    expect(screen.getByText('BML MUNJAL UNIVERSITY')).toBeTruthy();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
    expect(screen.getByText('BML MUNJAL UNIVERSITY')).toBeTruthy();

    fireEvent.press(screen.getByText('Mark ready', { includeHiddenElements: true }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(screen.queryByText('BML MUNJAL UNIVERSITY')).toBeNull();
    expect(screen.getByText('Mark ready', { includeHiddenElements: true })).toBeTruthy();
  });
});
