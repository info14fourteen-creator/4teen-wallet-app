module.exports = ({ config }) => {
  // Local Xcode and Gradle builds also embed this config. Only an explicit
  // opt-out (e.g. an offline fixture) may disable Wallet alerts.
  if (process.env.WALLET_INCOMING_PUSH === 'false') return config;
  const firebaseFile = process.env.WALLET_GOOGLE_SERVICES_FILE;
  return {
    ...config,
    android: { ...config.android, ...(firebaseFile ? { googleServicesFile: firebaseFile } : {}) },
    plugins: [...config.plugins, ['expo-notifications', {
      mode: process.env.WALLET_APNS_ENV === 'production' ? 'production' : 'development',
      defaultChannel: 'incoming-transfers',
    }]],
    extra: { ...config.extra, incomingPushEnabled: true },
  };
};
