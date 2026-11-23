import { CapacitorConfig } from '@capacitor/cli';
const config: CapacitorConfig = {
  appId: "io.ionic.demo.pg.cap.ng",
  appName: "Ecos",
  webDir: "www",
  server: {
    cleartext: true,
    androidScheme: 'http'
  }
};

export default config;
