const fs = require('node:fs');
const path = require('node:path');
const read = relative => fs.readFileSync(path.join(__dirname, relative), 'utf8');

describe('white application appearance', () => {
  test('Expo and the checked-in iOS project agree on light appearance', () => {
    expect(JSON.parse(read('app.json')).expo.userInterfaceStyle).toBe('light');
    expect(read('ios/contopmobile/Info.plist')).toMatch(/UIUserInterfaceStyle<\/key>\s*<string>Light<\/string>/);
    expect(read('app/_layout.tsx')).toContain('<StatusBar style="dark" />');
    for (const file of ['app/_layout.tsx', 'app/(session)/_layout.tsx', 'app/(connect)/_layout.tsx']) {
      expect(read(file)).toContain("backgroundColor: '#FFFFFF'");
    }
  });
  test('native launch background is white and the old black launch image is not rendered', () => {
    const color = JSON.parse(read('ios/contopmobile/Images.xcassets/SplashScreenBackground.colorset/Contents.json')).colors[0].color.components;
    for (const channel of ['red', 'green', 'blue']) expect(Number(color[channel])).toBe(1);
    const storyboard = read('ios/contopmobile/SplashScreen.storyboard');
    expect(storyboard).toContain('text="jerry助手"');
    expect(storyboard).not.toContain('<imageView');
  });
  test('captured video and camera instructions retain their own contrast', () => {
    expect(read('components/RemoteScreen.tsx')).toContain("backgroundColor: '#000'");
    expect(read('components/QRScanner.tsx')).toContain('text-white');
    expect(read('components/ExecutionInputBar.tsx')).toContain('testID="execution-activity"');
  });
});
