export default {
  exclude: ['typescript', 'eslint', 'ring-client-api', '@stylistic/eslint-plugin'],
  cooldown: '7d',
  overrides: [{ include: [/^(@camera\.ui\/|camera\.ui$|node-av(-light|-lgpl)?$|@seydx\/|electron$|@capacitor(-firebase)?\/|@(capawesome|capgo|aparajita|erkamyaman)\/capacitor-|capacitor-native-settings$|camera[-_]ui[-_]|github\.com\/(cameraui|seydx)\/)/], cooldown: 0 }],
};
