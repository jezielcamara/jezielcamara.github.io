const { defineConfig, devices } = require('@playwright/test');

const launchOptions = { executablePath: process.env.FUELROUTE_CHROMIUM };

module.exports = defineConfig({
  use: { baseURL: 'http://127.0.0.1:8767' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions } },
    { name: 'chromium-mobile', use: { ...devices['Pixel 7'], launchOptions } },
    { name: 'webkit', use: { ...devices['iPhone 13'] } }
  ],
  webServer: {
    command: 'python3 -m http.server 8767 --bind 127.0.0.1',
    cwd: require('node:path').join(__dirname, '..'),
    url: 'http://127.0.0.1:8767/fuelroute-ph.html',
    timeout: 10000
  }
});
