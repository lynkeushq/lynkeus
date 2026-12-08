// A launch from a push notification the person opened (`app.notification` with `cold`): the next mount of the app is that
// launch, and each notification library's "initial notification" call answers it once, as its native side does after
// a tap launched the app; the link it carries is the launch URL. Set by the driver's `notificationLaunch` before it
// mounts the app again, or by LYNKEUS_LAUNCH_NOTIFICATION for a host started for that launch.
import { qa } from 'lynkeus-agent';

import { log, onReset } from '../runtime.js';
import { setLaunchUrl } from './controls.js';
import { setLaunchAnswers } from './native.js';

type Answer = { result?: unknown; sync?: boolean };
type Launch = { answers?: Record<string, Answer>; url?: string };

// How many resets the pending launch outlives: the one that mounts the app for it, set by the command.
let survives = 0;
let pending = false;

const apply = (launch: Launch) => {
  const answers = Object.fromEntries(
    Object.entries(launch.answers ?? {}).filter(([key, a]) => key.includes('.') && a && typeof a === 'object' && 'result' in a),
  ) as Record<string, Answer>;
  setLaunchAnswers(answers);
  setLaunchUrl(typeof launch.url === 'string' && launch.url ? launch.url : null);
  pending = true;
  return { answers: Object.keys(answers).sort(), ...(launch.url ? { url: launch.url } : {}) };
};

const fromEnv = (): Launch | undefined => {
  const env = process.env;
  if (!env.LYNKEUS_LAUNCH_NOTIFICATION) return undefined;
  try {
    return JSON.parse(env.LYNKEUS_LAUNCH_NOTIFICATION) as Launch;
  } catch {
    log('notification launch: LYNKEUS_LAUNCH_NOTIFICATION is not JSON; ignored');
    return undefined;
  }
};

export const installNotifications = (): void => {
  const started = fromEnv();
  if (started) log(`notification launch: the app starts from a notification (${apply(started).answers.length} answers)`);
  onReset(() => {
    if (survives > 0) {
      survives -= 1;
      return;
    }
    if (!pending) return;
    pending = false;
    setLaunchAnswers({});
    setLaunchUrl(null);
  });
  qa.register('notificationLaunch', (params) => {
    const launched = apply((params ?? {}) as Launch);
    survives = 1;
    log(`notification launch: the next mount starts from a notification (${launched.answers.length} answers${launched.url ? `, ${launched.url}` : ''})`);
    return launched;
  });
};
