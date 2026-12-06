import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import {
  FlexibilityControl,
  computeDepartureWindow,
} from '../FlexibilityControl';
import { NudgeBottomSheet } from '../NudgeBottomSheet';
import { SuggestedPoolsSection } from '../SuggestedPoolsSection';
import { renderNudgeCopy } from '../nudgeTemplates';
import { NudgeRecord } from '../aiService';
import ProposalScreen, { formatCountdownSeconds } from '../../../../app/proposal/[id]';
import CreateRideRequestModal from '../../../../app/modals/create-request';
import AiInsightsScreen from '../../../../app/ai-insights';

const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
  }),
  useLocalSearchParams: () => ({ id: 'proposal-pool-1' }),
}));

jest.mock('../../auth/authStore', () => ({
  useAuthStore: (selector: (s: { user: { id: string } | null }) => unknown) =>
    selector({ user: { id: 'user-1' } }),
}));

jest.mock('../../maps/LocationPicker', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const { TouchableOpacity, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    LocationPicker: ({
      onSelect,
    }: {
      onSelect: (loc: { name: string; latitude: number; longitude: number }) => void;
    }) =>
      ReactActual.createElement(
        TouchableOpacity,
        {
          onPress: () =>
            onSelect({
              name: 'HUDA City Centre Metro',
              latitude: 28.4593,
              longitude: 77.0725,
            }),
        },
        ReactActual.createElement(Text, null, 'Pick HUDA Metro')
      ),
  };
});

jest.mock('../aiService', () => ({
  aiService: {
    fetchProposalDetail: jest.fn().mockResolvedValue({
      poolId: 'proposal-pool-1',
      originName: 'BMU Main Gate',
      destinationName: 'IGI Airport T3',
      departsAt: '2026-12-06T12:00:00.000Z',
      proposalExpiresAt: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      totalSeats: 4,
      seatsTaken: 1,
      invitedCount: 3,
      womenOnly: true,
      myDetourMinutes: 5,
      myShiftMinutes: 10,
      myShareEstimatePaise: 15000,
      mySoloFareEstimatePaise: 45000,
      myStatus: 'invited',
      poolStatus: 'proposed',
    }),
    respondToProposal: jest.fn().mockResolvedValue({ success: true, status: 'open' }),
    createRideRequest: jest.fn().mockResolvedValue({ requestId: 'req-created-1', error: null }),
    subscribeToRideRequest: jest.fn().mockReturnValue(() => {}),
    cancelRideRequest: jest.fn().mockResolvedValue({ success: true }),
    fetchAiInsights: jest.fn().mockResolvedValue({
      isInternal: true,
      activeModel: {
        id: 'model-v1',
        algorithm: 'lightgbm_poisson',
        data_composition: { data_source: 'synthetic', phase: 'synthetic', real_weeks: 0 },
        metrics: { mae: 0.41, ece: 0.04 },
      },
      forecastsNext48h: [
        {
          hotspot_id: 'huda',
          hotspot_name: 'HUDA Metro',
          direction: 'from_campus',
          bucket_start: '2026-12-06T12:00:00.000Z',
          expected_requests: 3.45,
          data_source: 'synthetic',
        },
      ],
      accuracyLast7d: [],
    }),
  },
}));

describe('AI Features Mobile Components', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('computes departure window and handles FlexibilityControl selection', async () => {
    const pref = new Date('2026-12-06T12:00:00.000Z');
    const win30 = computeDepartureWindow(pref, 30);
    expect(win30.latest.getTime() - win30.earliest.getTime()).toBe(60 * 60 * 1000);

    const onChange = jest.fn();
    await render(<FlexibilityControl value={15} preferredDeparture={pref} onChange={onChange} />);

    expect(screen.getByText('Exact')).toBeTruthy();
    expect(screen.getByText('± 15 min')).toBeTruthy();
    expect(screen.getByText('± 30 min')).toBeTruthy();
    expect(screen.getByText('± 45 min')).toBeTruthy();

    fireEvent.press(screen.getByText('± 30 min'));
    expect(onChange).toHaveBeenCalledWith(30);
  });

  it('renders Nudge copy deterministically from payload without inventing numbers', () => {
    const copy = renderNudgeCopy({
      type: 'shift_departure',
      from: {
        pool_id: null,
        departure_at: '2026-12-06T12:00:00.000Z',
        group_size: 1,
        share_inr: 180,
      },
      to: {
        pool_id: 'pool-2',
        departure_at: '2026-12-06T12:15:00.000Z',
        group_size: 4,
        share_inr: 95,
      },
      destination_name: 'HUDA Metro',
      shift_minutes: 15,
      saving_inr: 85,
      saving_pct: 47,
      detour_minutes: 6,
      estimate: true,
      algo_version: 'nudge-v1.0',
    });

    expect(copy.body).toContain('Leave 15 min later');
    expect(copy.body).toContain('join 3 others');
    expect(copy.body).toContain('About ₹95 each instead of ₹180');
    expect(copy.body).toContain('saving about ₹85');
    expect(copy.body).toContain('Estimates.');
    expect(copy.detourNote).toContain('6 min');
  });

  it('renders NudgeBottomSheet actions and handles stale response', async () => {
    const sampleNudge: NudgeRecord = {
      id: 'nudge-1',
      userId: 'user-1',
      type: 'shift_departure',
      status: 'sent',
      payload: {
        type: 'shift_departure',
        from: {
          pool_id: null,
          departure_at: '2026-12-06T12:00:00.000Z',
          group_size: 1,
          share_inr: 200,
        },
        to: {
          pool_id: 'pool-2',
          departure_at: '2026-12-06T12:15:00.000Z',
          group_size: 3,
          share_inr: 100,
        },
        destination_name: 'HUDA Metro',
        shift_minutes: 15,
        saving_inr: 100,
        saving_pct: 50,
        detour_minutes: 4,
        estimate: true,
        algo_version: 'nudge-v1.0',
      },
      poolId: 'pool-2',
      requestId: 'req-1',
      hotspotId: 'huda',
      direction: 'from_campus',
      expiresAt: '2026-12-06T13:00:00.000Z',
      createdAt: '2026-12-06T11:30:00.000Z',
    };

    const onAccept = jest.fn().mockResolvedValue({
      status: 'stale',
      reason: 'savings_changed',
      refreshed: {
        pool_id: 'pool-2',
        seats_taken: 3,
        total_seats: 4,
        share_inr: 115,
        saving_inr: 85,
      },
    });
    const onDismiss = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();

    await render(
      <NudgeBottomSheet
        visible
        nudge={sampleNudge}
        onClose={onClose}
        onAccept={onAccept}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByText(/Save about ₹100/)).toBeTruthy();
    fireEvent.press(screen.getByText('Accept shift'));

    await waitFor(() => {
      expect(screen.getByText('Pool details changed')).toBeTruthy();
    });

    fireEvent.press(screen.getByText("Don't suggest this route"));
    await waitFor(() => {
      expect(onDismiss).toHaveBeenCalledWith(sampleNudge, true);
    });
  });

  it('renders SuggestedPoolsSection states cleanly', async () => {
    const onRetry = jest.fn();
    const onSelect = jest.fn();

    const { rerender } = await render(
      <SuggestedPoolsSection
        pools={[]}
        loading
        error={null}
        onRetry={onRetry}
        onSelectPool={onSelect}
        refreshingDemo={false}
        demoRefreshMessage={null}
        onRefreshDemo={() => {}}
      />
    );
    expect(screen.getByTestId('suggested-skeleton')).toBeTruthy();

    await rerender(
      <SuggestedPoolsSection
        pools={[]}
        loading={false}
        error="Network offline"
        onRetry={onRetry}
        onSelectPool={onSelect}
        refreshingDemo={false}
        demoRefreshMessage={null}
        onRefreshDemo={() => {}}
      />
    );
    await fireEvent.press(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    await rerender(
      <SuggestedPoolsSection
        pools={[
          {
            id: 'pool-s1',
            originName: 'BMU Gate',
            destinationName: 'IGI Airport T3',
            departsAt: '2026-12-06T12:00:00.000Z',
            windowStart: null,
            windowEnd: null,
            totalSeats: 4,
            seatsTaken: 0,
            seatsLeft: 4,
            estimatedTotalFarePaise: 60000,
            estimatedSharePaise: 30000,
            status: 'suggested',
            originKind: 'system_suggested',
            womenOnly: true,
            matchReason: 'Popular route from campus',
            headline: 'IGI Airport T3',
          },
        ]}
        loading={false}
        error={null}
        onRetry={onRetry}
        onSelectPool={onSelect}
        refreshingDemo={false}
        demoRefreshMessage={null}
        onRefreshDemo={() => {}}
      />
    );
    expect(screen.getByText('IGI Airport T3')).toBeTruthy();
    expect(screen.getByText('Women-only')).toBeTruthy();
    expect(screen.getByText('0 of 4 joined · 4 seats left')).toBeTruthy();
    expect(screen.getByText('per rider (estimate)')).toBeTruthy();
  });

  it('renders ProposalScreen with countdown, detour, share, and Accept/Decline actions', async () => {
    expect(formatCountdownSeconds(125)).toBe('2:05');
    expect(formatCountdownSeconds(0)).toBe('Expired');

    await render(<ProposalScreen />);

    await waitFor(() => {
      expect(screen.getByText('IGI Airport T3')).toBeTruthy();
    });
    expect(screen.getByText('~5 min')).toBeTruthy();
    expect(screen.getByText(/about ₹150 \(estimate\)/)).toBeTruthy();

    fireEvent.press(screen.getByText('Accept'));
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/pool/[id]',
        params: { id: 'proposal-pool-1' },
      });
    });
  });

  it('submits CreateRideRequestModal and enters looking-for-pool state', async () => {
    await render(<CreateRideRequestModal />);

    await fireEvent.press(screen.getByText('Pick HUDA Metro'));
    await waitFor(() => {
      const btn = screen.getByRole('button', { name: 'Find compatible pool' });
      expect(btn.props.accessibilityState?.disabled).toBe(false);
    });
    await fireEvent.press(screen.getByText('Find compatible pool'));

    await waitFor(() => {
      expect(screen.getByText("We're looking for a pool")).toBeTruthy();
    });
    expect(screen.getByText('HUDA City Centre Metro')).toBeTruthy();
  });

  it('renders AiInsightsScreen with prominent SYNTHETIC banner', async () => {
    await render(<AiInsightsScreen />);

    await waitFor(() => {
      expect(screen.getByText('Forecasts are based on SYNTHETIC data')).toBeTruthy();
    });
    expect(screen.getByText(/lightgbm_poisson/)).toBeTruthy();
    expect(screen.getByText(/HUDA Metro/)).toBeTruthy();
  });
});
