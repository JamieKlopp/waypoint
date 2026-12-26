import type { CapacitorConfig } from '@capacitor/cli'

// Native shells for Waypoint. The web client is bundled into the app (webDir) and connects to
// whichever self-hosted Waypoint server the user enters on first launch. See docs/MOBILE.md.
const config: CapacitorConfig = {
  appId: 'app.waypoint.board',
  appName: 'Waypoint',
  webDir: 'dist/public',
  backgroundColor: '#0F172A',
  ios: {
    contentInset: 'never',
    backgroundColor: '#0F172A',
  },
  android: {
    backgroundColor: '#0F172A',
    // Self-hosted servers on a LAN are often plain http. The WebView still prefers https.
    allowMixedContent: true,
  },
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 600,
      backgroundColor: '#0F172A',
      showSpinner: false,
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#0F172A',
      overlaysWebView: true,
    },
    Keyboard: {
      resize: 'native',
    },
  },
}

export default config
