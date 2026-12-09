import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir:'./tests/browser',
  timeout:60000,
  workers:1,
  use:{
    baseURL:'http://127.0.0.1:8080',
    viewport:{width:393,height:851},
    isMobile:true,
    hasTouch:true,
    permissions:['camera'],
    screenshot:'only-on-failure',
    trace:'retain-on-failure',
    launchOptions:{
      executablePath:process.env.PLAYWRIGHT_CHROME_PATH || undefined,
      args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']
    }
  },
  webServer:{command:'npm run serve',url:'http://127.0.0.1:8080',reuseExistingServer:false}
});
