module.exports = ({ config }) => {
  const on = process.env.WALLET_INCOMING_PUSH === 'true';
  if (!on) return config;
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
