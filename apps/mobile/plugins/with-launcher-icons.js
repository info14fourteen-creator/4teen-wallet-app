const fs = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withXcodeProject } = require('expo/config-plugins');
const icons = require('../assets/launcher-icons/catalog.json');
const defaultIcon = 'black';
const alternates = icons.filter(name => name !== defaultIcon);

const launcher = [{
  action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
  category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
}];
const padding = {
  black: '#09080B', graphite: '#201E21', petrol: '#122526', indigo: '#15182A', plum: '#251724',
  porcelain: '#F2EFE7', champagne: '#EFDCB8', glacier: '#D8EBF6', sage: '#DAE4CD', lilac: '#E5DDEC',
};
const alternateName = name => 'AppIcon-' + name;

function configureAndroidManifest(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  const main = app.activity?.find(entry => entry.$['android:name'] === '.MainActivity');
  if (!main) throw new Error('4TEEN Android launcher activity not found');
  // MainActivity stays exported and enabled for deep links. Only one launcher alias is visible.
  main['intent-filter'] = (main['intent-filter'] ?? []).filter(filter =>
    !filter.category?.some(entry => entry.$['android:name'] === 'android.intent.category.LAUNCHER'));
  app.$['android:icon'] = '@mipmap/launcher_black';
  app.$['android:roundIcon'] = '@mipmap/launcher_black';
  app['activity-alias'] = [
    ...(app['activity-alias'] ?? []).filter(entry => !entry.$['android:name'].startsWith('.LauncherIcon_')),
    ...icons.map(name => ({
      $: {
        'android:name': '.LauncherIcon_v2_' + name,
        'android:enabled': String(name === defaultIcon),
        'android:exported': 'true',
        'android:targetActivity': '.MainActivity',
        'android:icon': '@mipmap/launcher_' + name,
        'android:label': '@string/app_name',
      },
      'intent-filter': launcher,
    })),
  ];
  return manifest;
}

async function writeAndroidResources(projectRoot, platformRoot) {
  const res = path.join(platformRoot, 'app/src/main/res');
  const raster = path.join(res, 'mipmap-nodpi');
  const adaptive = path.join(res, 'mipmap-anydpi-v26');
  await Promise.all([fs.mkdir(raster, { recursive: true }), fs.mkdir(adaptive, { recursive: true })]);
  await Promise.all(icons.map(async name => {
    const icon = 'launcher_' + name;
    const png = path.join(projectRoot, 'assets/launcher-icons/previews', name + '.png');
    await Promise.all([
      fs.copyFile(png, path.join(raster, icon + '.png')),
      fs.copyFile(png, path.join(raster, icon + '_art.png')),
      fs.writeFile(path.join(adaptive, icon + '.xml'),
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">' +
        '<background><color android:color="' + padding[name] + '" /></background>' +
        '<foreground><inset android:inset="21dp" android:drawable="@mipmap/' + icon + '_art" /></foreground>' +
        '</adaptive-icon>\n'),
    ]);
  }));
}

async function writeAppleResources(projectRoot, platformRoot, projectName) {
  const catalog = path.join(platformRoot, projectName, 'Images.xcassets');
  await Promise.all(alternates.map(async name => {
    const set = path.join(catalog, alternateName(name) + '.appiconset');
    await fs.mkdir(set, { recursive: true });
    await Promise.all([
      fs.copyFile(path.join(projectRoot, 'assets/launcher-icons', name + '.png'), path.join(set, 'Icon.png')),
      fs.writeFile(path.join(set, 'Contents.json'), JSON.stringify({
        images: [{ filename: 'Icon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }],
        info: { author: 'xcode', version: 1 },
      }, null, 2) + '\n'),
    ]);
  }));
}

module.exports = function withLauncherIcons(config) {
  config = withAndroidManifest(config, mod => {
    configureAndroidManifest(mod.modResults);
    return mod;
  });
  config = withDangerousMod(config, ['android', async mod => {
    await writeAndroidResources(mod.modRequest.projectRoot, mod.modRequest.platformProjectRoot);
    return mod;
  }]);
  return withXcodeProject(config, async mod => {
    const { projectRoot, platformProjectRoot, projectName } = mod.modRequest;
    await writeAppleResources(projectRoot, platformProjectRoot, projectName);
    const project = mod.modResults;
    const app = project.getTarget('com.apple.product-type.application');
    if (!app) throw new Error('4TEEN iOS target not found');
    const list = project.pbxXCConfigurationList()[app.target.buildConfigurationList];
    for (const { value } of list.buildConfigurations) {
      project.pbxXCBuildConfigurationSection()[value].buildSettings.ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES =
        '"' + alternates.map(alternateName).join(' ') + '"';
    }
    return mod;
  });
};
module.exports.configureAndroidManifest = configureAndroidManifest;
