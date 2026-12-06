// Mock react-native-worklets & react-native-reanimated
jest.mock('react-native-worklets', () => ({
  createSerializable: (v) => v,
  createWorkletRuntime: () => ({}),
  runOnJS: (fn) => fn,
  runOnRuntime: () => () => {},
  runOnUI: (fn) => fn,
  scheduleOnRN: (fn, ...args) => fn(...args),
  scheduleOnUI: (fn, ...args) => fn(...args),
}));

jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: {
    call: () => {},
    createAnimatedComponent: (c) => c,
    View: 'Animated.View',
    Text: 'Animated.Text',
    ScrollView: 'Animated.ScrollView',
  },
  useSharedValue: (v) => ({ value: v }),
  useDerivedValue: (fn) => ({ value: fn() }),
  useAnimatedStyle: (fn) => fn(),
  useAnimatedReaction: () => {},
  useAnimatedProps: (fn) => fn(),
  useReducedMotion: () => false,
  interpolateColor: (_value, _input, output) => output[0],
  cancelAnimation: () => {},
  withTiming: (v) => v,
  withSpring: (v) => v,
  withDelay: (_d, v) => v,
  withRepeat: (v) => v,
  withSequence: (...vals) => vals[vals.length - 1],
  Easing: {
    linear: (v) => v,
    ease: (v) => v,
    quad: (v) => v,
    cubic: (v) => v,
    in: () => (v) => v,
    out: () => (v) => v,
    inOut: () => (v) => v,
    bezier: () => (v) => v,
  },
  FadeIn: { duration: () => ({}) },
  FadeOut: { duration: () => ({}) },
  Layout: {},
}));

jest.mock('@gorhom/bottom-sheet', () => {
  const React = require('react');
  const { View } = require('react-native');
  const BottomSheet = React.forwardRef(({ children, ...props }, _ref) =>
    React.createElement(View, props, children)
  );
  BottomSheet.displayName = 'BottomSheet';
  return {
    __esModule: true,
    default: BottomSheet,
    BottomSheetView: ({ children, ...props }) => React.createElement(View, props, children),
    BottomSheetScrollView: ({ children, ...props }) => React.createElement(View, props, children),
    BottomSheetBackdrop: (props) => React.createElement(View, props),
    BottomSheetModalProvider: ({ children }) => React.createElement(View, null, children),
  };
});

// Mock expo-secure-store
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

// Mock expo-haptics
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(),
  notificationAsync: jest.fn(),
  selectionAsync: jest.fn(),
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
  },
  NotificationFeedbackType: {
    Success: 'success',
    Warning: 'warning',
    Error: 'error',
  },
}));

// Mock expo-notifications
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getExpoPushTokenAsync: jest.fn().mockResolvedValue({ data: 'ExponentPushToken[mock]' }),
  setNotificationHandler: jest.fn(),
  addNotificationReceivedListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
  addNotificationResponseReceivedListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
}));

// Mock Supabase
jest.mock('@supabase/supabase-js', () => ({
  createClient: jest.fn(() => ({
    auth: {
      signInWithOtp: jest.fn().mockResolvedValue({ data: {}, error: null }),
      verifyOtp: jest
        .fn()
        .mockResolvedValue({ data: { session: { user: { id: 'test-user-id' } } }, error: null }),
      signInWithPassword: jest
        .fn()
        .mockResolvedValue({ data: { session: { user: { id: 'test-user-id' } } }, error: null }),
      signUp: jest
        .fn()
        .mockResolvedValue({ data: { session: { user: { id: 'test-user-id' } } }, error: null }),
      getSession: jest.fn().mockResolvedValue({ data: { session: null }, error: null }),
      signOut: jest.fn().mockResolvedValue({ error: null }),
      onAuthStateChange: jest
        .fn()
        .mockReturnValue({ data: { subscription: { unsubscribe: jest.fn() } } }),
    },
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      insert: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockReturnThis(),
      delete: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      gte: jest.fn().mockReturnThis(),
      lte: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue({ data: [], error: null }),
      single: jest.fn().mockResolvedValue({ data: null, error: null }),
    })),
    functions: {
      invoke: jest.fn().mockResolvedValue({ data: null, error: null }),
    },
    rpc: jest.fn().mockResolvedValue({ data: null, error: null }),
    channel: jest.fn(() => ({
      on: jest.fn().mockReturnThis(),
      subscribe: jest.fn().mockReturnThis(),
      state: 'closed',
      joinedOnce: false,
    })),
    getChannels: jest.fn(() => []),
    removeChannel: jest.fn(),
  })),
}));
