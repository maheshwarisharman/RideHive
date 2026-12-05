module.exports = {
  preset: 'jest-expo',
  moduleNameMapper: {
    '^react-native/react-private-interface$':
      '<rootDir>/node_modules/react-native/src/react-private-interface.js',
    '^react-native/setup-env$':
      '<rootDir>/node_modules/react-native/src/setup-env.js',
    '^react-native/asset-registry$':
      '<rootDir>/node_modules/react-native/src/asset-registry.js',
    '^react-native/unstable-internals-do-not-use$':
      '<rootDir>/node_modules/react-native/src/unstable-internals-do-not-use.js',
    '^lucide-react-native$':
      '<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js',
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|lucide-react-native)',
  ],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/'],
};
