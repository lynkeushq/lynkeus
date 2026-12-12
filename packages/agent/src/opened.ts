import { ActionSheetIOS, Linking, Share } from 'react-native';

let last: { url: string; at: number } | undefined;
let sheet: { kind: string; at: number } | undefined;
let tracking = false;

/** Notes each URL the app hands the OS: a press that opens one sends the app behind the browser or another app. */
export const trackOpenedUrls = (): void => {
  if (tracking || typeof Linking?.openURL !== 'function') return;
  tracking = true;
  const openURL = Linking.openURL.bind(Linking);
  Linking.openURL = (url: string) => {
    last = { url, at: Date.now() };
    return openURL(url);
  };
  // A system sheet the app hands control to: drawn by the OS over the app on a device, by no one on a host.
  const noted = <A extends unknown[], R>(kind: string, fn: (...args: A) => R) =>
    ((...args: A) => {
      sheet = { kind, at: Date.now() };
      return fn(...args);
    }) as (...args: A) => R;
  if (typeof Share?.share === 'function') Share.share = noted('the system share sheet', Share.share.bind(Share));
  if (typeof ActionSheetIOS?.showShareActionSheetWithOptions === 'function')
    ActionSheetIOS.showShareActionSheetWithOptions = noted('the system share sheet', ActionSheetIOS.showShareActionSheetWithOptions.bind(ActionSheetIOS));
  if (typeof ActionSheetIOS?.showActionSheetWithOptions === 'function')
    ActionSheetIOS.showActionSheetWithOptions = noted('an iOS action sheet', ActionSheetIOS.showActionSheetWithOptions.bind(ActionSheetIOS));
};

/** The last URL the app opened at or after `since`, if any. */
export const openedSince = (since: number): string | undefined => (last && last.at >= since ? last.url : undefined);

/** The system sheet the app opened at or after `since` (the share sheet, an action sheet), if any. */
export const sheetSince = (since: number): string | undefined => (sheet && sheet.at >= since ? sheet.kind : undefined);

/** The last system sheet the app opened and when, for a screen read after a press that only opened it late. */
export const lastSheet = (): { kind: string; at: number } | undefined => sheet;
