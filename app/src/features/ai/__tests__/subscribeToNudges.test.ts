import { aiService } from '../aiService';
import { supabase } from '../../../lib/supabase';

describe('subscribeToNudges', () => {
  const channelMock = supabase.channel as jest.Mock;
  const removeChannelMock = supabase.removeChannel as jest.Mock;
  const getChannelsMock = supabase.getChannels as jest.Mock;

  afterEach(() => {
    channelMock.mockReset();
    channelMock.mockImplementation(() => ({
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(),
      state: 'closed',
      joinedOnce: false,
    }));
    removeChannelMock.mockReset();
    getChannelsMock.mockReset();
    getChannelsMock.mockReturnValue([]);
  });

  it('listens on a fresh channel when nothing is already subscribed', () => {
    const channel = {
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(),
      state: 'closed',
      joinedOnce: false,
    };
    channelMock.mockReturnValue(channel);

    const unsubscribe = aiService.subscribeToNudges('user-1', jest.fn());

    expect(channelMock).toHaveBeenCalledWith('user-nudges:user-1');
    expect(channel.on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({
        event: 'INSERT',
        table: 'nudges',
        filter: 'user_id=eq.user-1',
      }),
      expect.any(Function)
    );
    expect(channel.subscribe).toHaveBeenCalled();

    unsubscribe();
    expect(removeChannelMock).toHaveBeenCalledWith(channel);
  });

  it('does not add a listener to a channel that has already subscribed', () => {
    const joined = {
      topic: 'realtime:user-nudges:user-1',
      state: 'joined',
      joinedOnce: true,
      on: jest.fn(() => {
        throw new Error(
          'cannot add `postgres_changes` callbacks for realtime:user-nudges:user-1 after `subscribe()`.'
        );
      }),
      subscribe: jest.fn().mockReturnThis(),
    };
    const fresh = {
      topic: 'realtime:user-nudges:user-1:1',
      state: 'closed',
      joinedOnce: false,
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(),
    };

    getChannelsMock.mockReturnValue([joined]);
    channelMock.mockImplementation((name: string) =>
      name === 'user-nudges:user-1' ? joined : fresh
    );

    expect(() => aiService.subscribeToNudges('user-1', jest.fn())).not.toThrow();

    expect(joined.on).not.toHaveBeenCalled();
    expect(removeChannelMock).toHaveBeenCalledWith(joined);
    expect(fresh.on).toHaveBeenCalled();
    expect(fresh.subscribe).toHaveBeenCalled();
  });
});
