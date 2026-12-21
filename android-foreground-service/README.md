# PackRide Native Android Background GPS Setup

Browsers suspend JavaScript and Geolocation when a phone screen locks or another app is opened. To get **true continuous background GPS tracking** on Android bikes, build PackRide with Capacitor and the included Kotlin **Foreground Location Service**.

## Prerequisites
- Android Studio (with Android SDK 34+)
- Node.js 20+

## Build Steps

1. Install Capacitor packages in `d:\Trip`:
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android
   ```
2. Build the web app and add the Android platform:
   ```bash
   npm run build
   npx cap add android
   ```
3. Add Google Play Services Location to `android/app/build.gradle`:
   ```gradle
   implementation "com.google.android.gms:play-services-location:21.3.0"
   ```
4. Copy the Kotlin files into `android/app/src/main/java/app/packride/tracker/`:
   - `LocationForegroundService.kt`
   - `LocationTrackingPlugin.kt`
5. Register `LocationTrackingPlugin::class.java` in `MainActivity.java` / `MainActivity.kt`:
   ```kotlin
   registerPlugin(LocationTrackingPlugin::class.java)
   ```
6. Merge `AndroidManifest.permissions.xml` into `android/app/src/main/AndroidManifest.xml`.
7. Sync & open in Android Studio to build the APK:
   ```bash
   npm run build && npx cap sync android
   npx cap open android
   ```

## How It Works
- When a rider joins or starts a trip inside the Android app, PackRide automatically calls `PackRideLocation.startTracking(...)` via `src/services/nativeTracking.ts`.
- `LocationForegroundService` runs with `foregroundServiceType="location"`, a persistent notification (with **Stop Sharing** action), a partial `WakeLock`, and `FusedLocationProviderClient`.
- GPS fixes are uploaded directly over HTTPS to `/api/trips/:tripId/location` even when the screen is locked or Google Maps / WhatsApp is open in the foreground.
- When the Host ends & clears the trip, the backend returns HTTP `403`/`404`/`410`, and the Android service **automatically stops itself and removes its notification**.
- If the phone is completely powered off, no fake locations are emitted — the Host retains the last known pin until the phone restarts and resumes tracking.
