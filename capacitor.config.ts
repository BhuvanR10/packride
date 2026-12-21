/**
 * Capacitor configuration for packaging PackRide as a native Android APK
 * with a real Foreground Location Service for continuous screen-off GPS tracking.
 *
 * Setup (see android-foreground-service/README.md):
 *   npm install @capacitor/core @capacitor/cli @capacitor/android
 *   npx cap add android
 *   npm run build && npx cap sync android
 *   npx cap open android
 */
const config = {
  appId: 'app.packride.tracker',
  appName: 'PackRide',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#0f172a',
  },
};

export default config;
