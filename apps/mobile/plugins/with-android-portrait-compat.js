const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

// Android 16 otherwise ignores requested orientation on larger screens.
const restrictedResizability = 'android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY';

module.exports = function withAndroidPortraitCompat(config) {
  return withAndroidManifest(config, (configWithManifest) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(configWithManifest.modResults);
    const properties = application.property ?? [];
    application.property = [
      ...properties.filter(({ $ }) => $['android:name'] !== restrictedResizability),
      { $: { 'android:name': restrictedResizability, 'android:value': 'true' } },
    ];
    return configWithManifest;
  });
};
