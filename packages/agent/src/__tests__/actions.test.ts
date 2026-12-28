import { describe, expect, it, jest } from '@jest/globals';
import { Linking } from 'react-native';

import type { Backend } from '../backend';
import { createHandlers, dispatch } from '../handlers';
import { noNavigation } from '../navigation';
import { trackOpenedUrls } from '../opened';
import type { Element } from '../protocol';

const element = (over: Partial<Element>): Element => ({
  i: 0,
  kind: 'button',
  frame: { x: 0, y: 0, w: 100, h: 40 },
  enabled: true,
  depth: 0,
  ...over,
});

const fakeBackend = (elements: Element[]) => {
  const swipeOn = jest.fn(async () => undefined);
  const swipe = jest.fn(async () => undefined);
  const backend: Backend = {
    name: 'fake',
    native: false,
    snapshot: () => ({ elements }),
    commitCount: () => 0,
    window: () => ({ w: 390, h: 844 }),
    press: async () => undefined,
    pressPoint: async () => undefined,
    pressJs: async () => undefined,
    typeText: async () => undefined,
    deleteBackward: async () => undefined,
    dismissKeyboard: async () => undefined,
    submit: async () => undefined,
    swipe,
    swipeOn,
    debug: () => null,
  };
  return { backend, swipeOn, swipe };
};

describe('acting on what the platform does not present', () => {
  const slider = element({ testId: 'slide-to-confirm', hidden: 'inert' });

  it('finds an inert element but refuses to swipe it', async () => {
    const { backend, swipeOn, swipe } = fakeBackend([slider]);
    const handlers = createHandlers(noNavigation, backend);

    const found = (await dispatch(handlers, 'find', { testId: 'slide-to-confirm' })) as Element | null;
    expect(found?.testId).toBe('slide-to-confirm');

    await expect(dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' })).rejects.toThrow(/not presented \(inert\)/);
    expect(swipeOn).not.toHaveBeenCalled();
    expect(swipe).not.toHaveBeenCalled();
  });

  it('waits for an element that is still becoming interactive', async () => {
    const live = { ...slider };
    const { backend, swipeOn } = fakeBackend([live]);
    const handlers = createHandlers(noNavigation, backend);
    setTimeout(() => {
      live.hidden = undefined;
    }, 200);
    await dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' });
    expect(swipeOn).toHaveBeenCalledTimes(1);
  });

  it('waits out an element that flickers inert while it lands', async () => {
    const live = { ...slider, hidden: undefined as Element['hidden'] };
    const { backend, swipeOn } = fakeBackend([live]);
    const handlers = createHandlers(noNavigation, backend);
    setTimeout(() => {
      live.hidden = 'inert';
    }, 20);
    setTimeout(() => {
      live.hidden = undefined;
    }, 300);
    await dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' });
    expect(swipeOn).toHaveBeenCalledTimes(1);
  });

  it('swipes an element whose reads disagree while a native host updates its tree', async () => {
    // Every read of the tree comes back different for a while: inert, presented, inert, ...
    let reads = 0;
    const { backend, swipeOn } = fakeBackend([]);
    backend.snapshot = () => {
      reads += 1;
      return { elements: [{ ...slider, hidden: reads < 12 && reads % 2 === 1 ? 'inert' : undefined }] };
    };
    const handlers = createHandlers(noNavigation, backend);

    await dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' });
    expect(swipeOn).toHaveBeenCalledTimes(1);
  });

  it('waits for a landing target on a virtual clock that jumps ahead while it sleeps', async () => {
    // fastsim's Date.now runs on the host's virtual clock: each look finds a second gone, while the native tree is still
    // the same few reads away from presenting the control.
    let reads = 0;
    const { backend, swipeOn } = fakeBackend([]);
    backend.snapshot = () => {
      reads += 1;
      return { elements: [{ ...slider, hidden: reads < 16 ? 'inert' : undefined }] };
    };
    const realNow = Date.now;
    let virtual = realNow();
    Date.now = () => (virtual += 1000);
    try {
      const handlers = createHandlers(noNavigation, backend);
      await dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' });
    } finally {
      Date.now = realNow;
    }
    expect(swipeOn).toHaveBeenCalledTimes(1);
  });

  it('swipes the same element once it is presented', async () => {
    const { backend, swipeOn } = fakeBackend([{ ...slider, hidden: undefined }]);
    const handlers = createHandlers(noNavigation, backend);

    await dispatch(handlers, 'swipe', { target: { testId: 'slide-to-confirm' }, direction: 'right' });
    expect(swipeOn).toHaveBeenCalledTimes(1);
  });
});

describe('navigating right after a launch', () => {
  it('waits for the app to mount its navigation container', async () => {
    let ready = false;
    const navigate = jest.fn();
    const handlers = createHandlers({ ...noNavigation, isReady: () => ready, navigate }, fakeBackend([]).backend);
    setTimeout(() => {
      ready = true;
    }, 120);

    await dispatch(handlers, 'navigate', { name: 'Auth.FindAccount' });
    expect(ready).toBe(true);
    expect(navigate).toHaveBeenCalledWith('Auth.FindAccount', undefined);
  });
});

describe('waiting for an enabled control', () => {
  it('does not return while the target is present but disabled', async () => {
    const target = element({ testId: 'next', enabled: false });
    const { backend } = fakeBackend([target]);
    let enabled = false;
    backend.snapshot = () => ({ elements: [{ ...target, enabled }] });
    setTimeout(() => {
      enabled = true;
    }, 120);
    const handlers = createHandlers(noNavigation, backend);

    await dispatch(handlers, 'waitFor', { target: { testId: 'next' }, enabled: true, timeoutMs: 500 });
    expect(enabled).toBe(true);
  });
  it('does not return while the target is enabled but inert (a pager whose last page has not landed)', async () => {
    const target = element({ testId: 'slide-to-confirm' });
    const { backend } = fakeBackend([target]);
    let inert = true;
    backend.snapshot = () => ({ elements: [{ ...target, ...(inert ? { hidden: 'inert' as const } : {}) }] });
    setTimeout(() => {
      inert = false;
    }, 120);
    const handlers = createHandlers(noNavigation, backend);

    await dispatch(handlers, 'waitFor', { target: { testId: 'slide-to-confirm' }, enabled: true, timeoutMs: 500 });
    expect(inert).toBe(false);
  });

  it('without enabled, an inert control is not there yet: the press after the wait would refuse it', async () => {
    const target = element({ testId: 'continue-button' });
    const { backend } = fakeBackend([target]);
    let inert = true;
    backend.snapshot = () => ({ elements: [{ ...target, ...(inert ? { hidden: 'inert' as const } : {}) }] });
    setTimeout(() => {
      inert = false;
    }, 120);
    const handlers = createHandlers(noNavigation, backend);

    await dispatch(handlers, 'waitFor', { target: { testId: 'continue-button' }, timeoutMs: 500 });
    expect(inert).toBe(false);
  });

  it('times out on a control that stays inert, and says why', async () => {
    const { backend } = fakeBackend([element({ testId: 'continue-button', hidden: 'inert' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'continue-button' }, timeoutMs: 100 })).rejects.toThrow(
      /inert .*a press or a swipe on it would be refused/,
    );
  });

  it('with scroll, says a scroll does not turn on a control the app keeps inert (a pager that must reach its last page)', async () => {
    const { backend } = fakeBackend([element({ testId: 'create-button', hidden: 'inert' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'create-button' }, scroll: true, timeoutMs: 100 })).rejects.toThrow(
      /would be refused\. scroll .* does not turn on a control the app keeps inert .*app\.swipe on the pager once per page/,
    );
  });

  for (const scroll of [false, true]) {
    it(`an inert view a gesture handler draws (a slider) is not there yet${scroll ? ', with scroll too' : ''}: the swipe after the wait would refuse it`, async () => {
      const slider = element({ kind: 'view', testId: 'slide-to-confirm' });
      const { backend } = fakeBackend([slider]);
      let inert = true;
      backend.snapshot = () => ({ elements: [{ ...slider, ...(inert ? { hidden: 'inert' as const } : {}) }] });
      setTimeout(() => {
        inert = false;
      }, 120);
      const handlers = createHandlers(noNavigation, backend);
      await dispatch(handlers, 'waitFor', { target: { testId: 'slide-to-confirm' }, scroll, timeoutMs: 500 });
      expect(inert).toBe(false);
    });
  }

  it('an inert text still counts as there: it is read, not pressed', async () => {
    const { backend } = fakeBackend([element({ kind: 'text', testId: 'balance', text: '$ 10', hidden: 'inert' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'balance' }, timeoutMs: 100 })).resolves.toBeDefined();
  });

  it('an inert input counts as there, enabled too: a one-time-code field under its digit boxes takes no touches by design, and type fills it', async () => {
    const otp = element({ kind: 'input', testId: 'otp-input', hidden: 'inert' });
    const { backend } = fakeBackend([otp]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'otp-input' }, timeoutMs: 100 })).resolves.toBeDefined();
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'otp-input' }, enabled: true, timeoutMs: 100 })).resolves.toBeDefined();
    await expect(dispatch(handlers, 'waitFor', { anyOf: [{ testId: 'otp-input' }], timeoutMs: 100 })).resolves.toMatchObject({
      matched: { testId: 'otp-input' },
    });
  });

  it('an inert input that cannot be edited is still not enabled', async () => {
    const { backend } = fakeBackend([element({ kind: 'input', testId: 'otp-input', enabled: false, hidden: 'inert' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'otp-input' }, enabled: true, timeoutMs: 100 })).rejects.toThrow(/Timed out/);
  });

  it('a gone wait for a route ends once that route is no longer the focused one, and runs out while it still is', async () => {
    const { backend } = fakeBackend([]);
    let path = ['Cash.Tabs', 'Error.Main'];
    const navigation = { ...noNavigation, currentRoute: () => ({ name: path.at(-1)! }), path: () => path };
    const handlers = createHandlers(navigation, backend);
    setTimeout(() => {
      path = ['Cash.Tabs', 'Home.Main'];
    }, 50);
    await expect(dispatch(handlers, 'waitFor', { route: 'Error.Main', gone: true, timeoutMs: 1000 })).resolves.toMatchObject({ route: 'Home.Main' });
    await expect(dispatch(handlers, 'waitFor', { route: 'Home.Main', gone: true, timeoutMs: 100 })).rejects.toThrow(/Home\.Main +to disappear/);
    // A navigator the focused screen sits in is still there.
    await expect(dispatch(handlers, 'waitFor', { route: 'Cash.Tabs', gone: true, timeoutMs: 100 })).rejects.toThrow(/to disappear/);
  });

  it('a gone wait still sees an inert control as there', async () => {
    const { backend } = fakeBackend([element({ testId: 'spinner', hidden: 'inert' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'spinner' }, gone: true, timeoutMs: 100 })).rejects.toThrow(/to disappear/);
  });
});

it('a targeted swipe starts after the target stops moving', async () => {
  const started = Date.now();
  const fieldY = () => Math.max(200, 600 - ((Date.now() - started) / 300) * 400);
  const { backend } = fakeBackend([]);
  let from: { x: number; y: number } | undefined;
  const handlers = createHandlers(noNavigation, {
    ...backend,
    snapshot: () => ({ elements: [element({ kind: 'button', testId: 'row', frame: { x: 0, y: fieldY(), w: 300, h: 40 } })] }),
    swipeOn: undefined,
    swipe: async (start) => {
      from = start;
    },
  });

  await dispatch(handlers, 'swipe', { target: { testId: 'row' }, direction: 'left', distance: 100 });
  expect(from).toEqual({ x: 292, y: 220 });
});

describe('typing into a field the keyboard moves', () => {
  it('types once the field has landed, on a device', async () => {
    let pressedAt: number | undefined;
    // The field slides from 600 to 200 over the 300 ms after the tap, as a screen collapsing for the keyboard.
    const fieldY = () => (pressedAt === undefined ? 600 : Math.max(200, 600 - ((Date.now() - pressedAt) / 300) * 400));
    const typedAt: number[] = [];
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => ({ elements: [element({ kind: 'input', testId: 'search', frame: { x: 0, y: fieldY(), w: 300, h: 40 } })] }),
      press: async () => {
        pressedAt = Date.now();
      },
      typeText: async () => {
        typedAt.push(fieldY());
      },
    });

    await dispatch(handlers, 'type', { target: { testId: 'search' }, text: 'ab' });
    expect(typedAt).toEqual([200, 200]);
  });

  it('on a host, which has no keyboard, types at once and does not wait for one to slide away', async () => {
    const typed: string[] = [];
    let blurred = 0;
    const { backend } = fakeBackend([]);
    const field = element({ kind: 'input', testId: 'email' });
    const go = element({ i: 1, testId: 'go', frame: { x: 0, y: 100, w: 100, h: 40 } });
    let focused = false;
    const handlers = createHandlers(noNavigation, {
      ...backend,
      snapshot: () => ({ elements: [{ ...field, focused }, go] }),
      press: async (e) => {
        focused = e.kind === 'input';
      },
      typeText: async (chunk) => {
        typed.push(chunk);
      },
      dismissKeyboard: async () => {
        blurred++;
        focused = false;
      },
    });
    const started = Date.now();
    await dispatch(handlers, 'type', { target: { testId: 'email' }, text: 'ana@example.test' });
    await dispatch(handlers, 'press', { testId: 'go' });
    expect(typed.join('')).toBe('ana@example.test');
    expect(blurred).toBe(1);
    // A device spends 25 ms a key, 80 ms for the keyboard to attach and 300 ms for it to slide away: 855 ms here.
    expect(Date.now() - started).toBeLessThan(250);
  });
});

describe('a view the app did not draw in front of it', () => {
  const withSystem = (elements: Element[], frame = { x: 0, y: 0, w: 390, h: 844 }) => {
    const { backend } = fakeBackend(elements);
    const press = jest.fn(async (_: Element) => undefined);
    return { backend: { ...backend, snapshot: () => ({ elements, system: { frame } }), press }, press };
  };

  it('refuses a press under a prompt another process draws, and says how to get past it', async () => {
    const { backend, press } = withSystem([element({ testId: 'login', covered: true })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'press', { testId: 'login' })).rejects.toThrow(/under a view the app did not draw.*relaunch the app/);
    expect(press).not.toHaveBeenCalled();
  });

  it('names the buttons of an alert it can read', async () => {
    const { backend } = withSystem([
      element({ testId: 'delete', covered: true }),
      element({ i: 1, text: 'Cancel', system: true, frame: { x: 100, y: 477, w: 54, h: 20 } }),
    ]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'press', { testId: 'delete' })).rejects.toThrow(/press one of its buttons first \("Cancel"\)/);
  });

  it("presses an alert's button by its text", async () => {
    const cancel = element({ i: 1, text: 'Cancel', system: true, frame: { x: 100, y: 477, w: 54, h: 20 } });
    const { backend, press } = withSystem([element({ testId: 'delete', covered: true }), cancel]);
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'press', { text: 'Cancel' });
    expect(press).toHaveBeenCalledWith(cancel, 50);
  });

  it('lets a press through outside what the view covers', async () => {
    const { backend, press } = withSystem([element({ testId: 'tab', covered: true, frame: { x: 0, y: 800, w: 100, h: 40 } })], { x: 0, y: 0, w: 390, h: 100 });
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'press', { testId: 'tab' });
    expect(press).toHaveBeenCalledTimes(1);
  });
});

describe('a press that opens a URL', () => {
  it('says which, so the driver knows the browser or another app is coming to the front', async () => {
    // The app's own Linking, as the agent finds it when it starts.
    jest.spyOn(Linking, 'openURL').mockImplementation(async () => undefined);
    trackOpenedUrls();
    const card = element({ testId: 'card' });
    const { backend } = fakeBackend([card]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      press: async () => {
        await Linking.openURL('https://example.com/docs');
      },
    });
    expect(await dispatch(handlers, 'press', { testId: 'card' })).toMatchObject({ opened: 'https://example.com/docs' });
    const { backend: still } = fakeBackend([card]);
    expect(await dispatch(createHandlers(noNavigation, still), 'press', { testId: 'card' })).not.toHaveProperty('opened');
  });
});

describe('a target a wait found is one a press finds', () => {
  it('a scroll wait returns only once the list stops coasting, where a press will look', async () => {
    // After the wait's swipe the list coasts for 300 ms: the row passes through the window and leaves it, then the
    // list settles with it back in view.
    let swipedAt: number | undefined;
    const rowY = () => {
      if (swipedAt === undefined) return 1200;
      const t = Date.now() - swipedAt;
      return t < 100 ? 1200 - t * 8 : t < 300 ? 400 - (t - 100) * 3 : 500;
    };
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => ({
        elements: [
          element({ kind: 'scroll', frame: { x: 0, y: 0, w: 390, h: 844 } }),
          element({ i: 1, text: 'Button', frame: { x: 0, y: rowY(), w: 300, h: 40 } }),
        ],
      }),
      swipe: async () => {
        swipedAt = Date.now();
      },
    });
    await dispatch(handlers, 'waitFor', { target: { text: 'Button' }, scroll: true, timeoutMs: 3000 });
    expect(Date.now() - swipedAt!).toBeGreaterThanOrEqual(300);
    expect(rowY()).toBe(500);
  });

  it('a press whose target slides away while it settles brings it back once and presses it', async () => {
    let gone = false;
    let scrolledBack = 0;
    const presses: string[] = [];
    const { backend } = fakeBackend([]);
    let looks = 0;
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => {
        looks++;
        // Moving on the first looks, then recycled away; back once the wait scrolls to it.
        if (!gone && looks > 3) gone = true;
        const row = element({ i: 1, text: 'Button', frame: { x: 0, y: 300 + looks, w: 300, h: 40 } });
        return {
          elements: [
            element({ kind: 'scroll', frame: { x: 0, y: 0, w: 390, h: 844 } }),
            ...(gone ? [] : [{ ...row, frame: { ...row.frame, y: scrolledBack ? 300 : row.frame.y } }]),
          ],
        };
      },
      swipe: async () => {
        scrolledBack++;
        gone = false;
        looks = -1_000_000;
      },
      press: async (e) => {
        presses.push(e.text ?? '');
      },
    });
    await dispatch(handlers, 'press', { text: 'Button' });
    expect(scrolledBack).toBe(1);
    expect(presses).toEqual(['Button']);
  });

  it('says the target left while the press waited, when it does not come back', async () => {
    let looks = 0;
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      snapshot: () => {
        looks++;
        return { elements: looks < 3 ? [element({ text: 'Button', frame: { x: 0, y: 300 + looks * 10, w: 300, h: 40 } })] : [] };
      },
    });
    await expect(dispatch(handlers, 'press', { text: 'Button' })).rejects.toThrow(
      /^No element matches \{"text":"Button"\}: it was on screen \d+ ms before, and left while the press waited for it to hold still/,
    );
  });

  it('names what is in the tree but not presented, rather than calling it absent', async () => {
    const { backend } = fakeBackend([element({ text: 'Close drawer', hidden: 'a11y' })]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'press', { text: 'Close drawer' })).rejects.toThrow(
      'No element matches {"text":"Close drawer"}: one is in the tree but not presented (a11y)',
    );
  });
});

describe('a scroll wait for a target under a bar', () => {
  it('does not count a covered target as found: it scrolls it out from under in a short move, not past the window', async () => {
    // The tab bar covers y 760..844; the row is under it until the list moves it up.
    let offset = 0;
    const swipes: { from: { y: number }; to: { y: number } }[] = [];
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => {
        const y = 780 - offset;
        return {
          elements: [
            element({ kind: 'scroll', frame: { x: 0, y: 0, w: 390, h: 760 } }),
            element({ i: 1, text: 'Button', frame: { x: 0, y, w: 300, h: 40 }, covered: y + 20 > 760 }),
          ],
        };
      },
      swipe: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        swipes.push({ from, to });
        offset += from.y - to.y;
      },
    });
    const answer = (await dispatch(handlers, 'waitFor', { target: { text: 'Button' }, scroll: true, timeoutMs: 3000 })) as { waitedMs: number };
    expect(swipes.length).toBe(1);
    // Moved up, by little more than its own height: still well inside the window.
    expect(swipes[0]!.from.y).toBeGreaterThan(swipes[0]!.to.y);
    expect(offset).toBeLessThan(200);
    expect(780 - offset).toBeGreaterThan(0);
    expect(answer.waitedMs).toBeGreaterThan(0);
  });
});

describe('back, as a person goes back', () => {
  const navigation = (drawerOpen: boolean) => {
    const goBack = jest.fn();
    const closeDrawer = jest.fn(() => drawerOpen);
    return { adapter: { ...noNavigation, canGoBack: () => true, goBack, closeDrawer, currentRoute: () => ({ name: 'DemoShowroom' }) }, goBack, closeDrawer };
  };

  it('closes an open drawer navigator first and leaves the route alone', async () => {
    const { backend } = fakeBackend([]);
    const nav = navigation(true);
    expect(await dispatch(createHandlers(nav.adapter, backend), 'back', undefined)).toEqual({ route: 'DemoShowroom', closed: 'drawer' });
    expect(nav.goBack).not.toHaveBeenCalled();
  });

  it('presses a drawer’s own close overlay when no navigator holds the drawer, then pops only once it is gone', async () => {
    let open = true;
    const overlay = () => (open ? [element({ i: 3, kind: 'button', accessibilityLabel: 'Close drawer' })] : []);
    const { backend } = fakeBackend([]);
    const nav = navigation(false);
    const handlers = createHandlers(nav.adapter, {
      ...backend,
      snapshot: () => ({ elements: overlay() }),
      press: async () => {
        open = false;
      },
    });
    expect(await dispatch(handlers, 'back', undefined)).toEqual({ route: 'DemoShowroom', closed: 'Close drawer' });
    expect(nav.goBack).not.toHaveBeenCalled();
    expect(await dispatch(handlers, 'back', undefined)).toEqual({ route: 'DemoShowroom' });
    expect(nav.goBack).toHaveBeenCalledTimes(1);
  });
});

describe('back with a drawer no navigator holds', () => {
  it('closes it through the backend before it pops the route', async () => {
    const { backend } = fakeBackend([]);
    const goBack = jest.fn();
    let open = true;
    const handlers = createHandlers(
      { ...noNavigation, canGoBack: () => true, goBack, currentRoute: () => ({ name: 'DemoShowroom' }) },
      {
        ...backend,
        closeDrawer: () => {
          const was = open;
          open = false;
          return was;
        },
      },
    );
    expect(await dispatch(handlers, 'back', undefined)).toEqual({ route: 'DemoShowroom', closed: 'drawer' });
    expect(goBack).not.toHaveBeenCalled();
    await dispatch(handlers, 'back', undefined);
    expect(goBack).toHaveBeenCalledTimes(1);
  });

  it('tells an open react-native-drawer-layout Drawer by its own props', async () => {
    const { isOpenDrawer } = await import('../presentation');
    const drawer = { open: true, onClose: () => undefined, renderDrawerContent: () => null };
    expect(isOpenDrawer(drawer)).toBe(true);
    expect(isOpenDrawer({ ...drawer, open: false })).toBe(false);
    expect(isOpenDrawer({ ...drawer, drawerType: 'permanent' })).toBe(false);
    // A modal or snackbar with open and onClose is not a drawer.
    expect(isOpenDrawer({ open: true, onClose: () => undefined })).toBe(false);
  });
});

describe('a scroll wait with a drawer open', () => {
  it('swipes along the target’s column, not on a scroller behind the drawer, and fails if the drawer closes', async () => {
    const behind = element({ i: 0, kind: 'scroll', testId: 'screen-list', frame: { x: 300, y: 0, w: 390, h: 844 } });
    const row = element({ i: 1, testId: 'row', text: 'Button', frame: { x: 40, y: -300, w: 200, h: 40 } });
    let open = true;
    const from: { x: number }[] = [];
    const { backend } = fakeBackend([behind, row]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      drawerOpen: () => open,
      swipe: async (start) => {
        from.push(start);
        open = false;
      },
    });
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'row' }, scroll: true, timeoutMs: 3000 })).rejects.toThrow(/closed the open drawer/);
    expect(from).toHaveLength(1);
    expect(from[0]!.x).toBeLessThan(300);
  });
});

describe('a press on a screen whose content above is still loading', () => {
  it('on a device, waits for the commits to stop and presses the target where it ends up', async () => {
    const buy = element({ testId: 'buy', frame: { x: 0, y: 100, w: 100, h: 40 } });
    const { backend } = fakeBackend([buy]);
    let commits = 0;
    const pressed: number[] = [];
    Object.assign(backend, {
      native: true,
      commitCount: () => commits,
      press: async (e: Element) => {
        pressed.push(e.frame.y);
      },
    });
    // A banner arrives above after the target has held still for one look, and pushes it down.
    const commit = setInterval(() => commits++, 30);
    setTimeout(() => {
      buy.frame = { ...buy.frame, y: 180 };
    }, 150);
    setTimeout(() => clearInterval(commit), 250);
    const handlers = createHandlers(noNavigation, backend);
    const result = (await dispatch(handlers, 'press', { testId: 'buy' })) as { y: number; moved?: unknown };
    expect(pressed).toEqual([180]);
    expect(result.y).toBe(200);
    expect(result.moved).toBeUndefined();
  });

  it('presses again when a scroll took the touch, and only then', async () => {
    const run = async (outcomes: ('released' | 'taken' | undefined)[]) => {
      const { backend } = fakeBackend([element({ testId: 'buy' })]);
      let presses = 0;
      let stopped = 0;
      Object.assign(backend, {
        native: true,
        press: async () => {
          presses++;
        },
        followPress: () => ({ outcome: () => outcomes[presses - 1], stop: () => stopped++ }),
      });
      const result = (await dispatch(createHandlers(noNavigation, backend), 'press', { testId: 'buy' })) as { taken?: number };
      expect(stopped).toBe(presses);
      return { presses, taken: result.taken };
    };
    expect(await run(['released'])).toEqual({ presses: 1, taken: undefined });
    expect(await run(['taken', 'released'])).toEqual({ presses: 2, taken: 1 });
    // Neither released nor taken by a scroll: a gesture may have answered it, so it is not sent twice.
    expect(await run([undefined])).toEqual({ presses: 1, taken: undefined });
    expect(await run(['taken', 'taken', 'taken'])).toEqual({ presses: 3, taken: 3 });
  });

  it('says the target moved out from under the finger when it does so during the tap', async () => {
    const shown = [element({ testId: 'buy', frame: { x: 0, y: 100, w: 100, h: 40 } })];
    const { backend } = fakeBackend(shown);
    Object.assign(backend, {
      // Each read is a new snapshot, as the agent's tree walk makes one.
      press: async () => {
        shown[0] = element({ testId: 'buy', frame: { x: 0, y: 300, w: 100, h: 40 } });
      },
    });
    const handlers = createHandlers(noNavigation, backend);
    const result = (await dispatch(handlers, 'press', { testId: 'buy' })) as { moved?: unknown };
    expect(result.moved).toEqual({ from: { x: 0, y: 100, w: 100, h: 40 }, to: { x: 0, y: 300, w: 100, h: 40 } });
  });

  it('on a quiet screen, presses without waiting for anything more', async () => {
    const buy = element({ testId: 'buy' });
    const { backend } = fakeBackend([buy]);
    Object.assign(backend, { native: true });
    const handlers = createHandlers(noNavigation, backend);
    const started = Date.now();
    const result = (await dispatch(handlers, 'press', { testId: 'buy' })) as { moved?: unknown };
    expect(Date.now() - started).toBeLessThan(300);
    expect(result.moved).toBeUndefined();
  });
});

describe('a scroll wait on a screen with things that scroll sideways', () => {
  const pager = { frame: { x: 0, y: 0, w: 390, h: 844 }, pager: true };

  it('never swipes a pager to reach a target: it scrolls this page down, strictly vertically, and finds the one here', async () => {
    let offset = 0;
    const swipes: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      snapshot: () => ({
        elements: [
          // The same control on the next tab's page, peeking in from the right.
          element({ testId: 'pay', frame: { x: 385, y: 300, w: 100, h: 40 }, across: pager }),
          ...(offset > 0 ? [element({ i: 1, testId: 'pay', frame: { x: 20, y: 600, w: 100, h: 40 }, across: pager })] : []),
        ],
      }),
      swipe: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        swipes.push({ from, to });
        offset += from.y - to.y;
      },
    });
    await dispatch(handlers, 'waitFor', { target: { testId: 'pay' }, scroll: true, timeoutMs: 3000 });
    expect(swipes.length).toBe(1);
    expect(swipes[0]!.from.x).toBe(swipes[0]!.to.x);
    expect(swipes[0]!.from.y).toBeGreaterThan(swipes[0]!.to.y);
  });

  it('says a target only on another page of a pager is there, when neither scrolling this page nor turning the pager brought it', async () => {
    const { backend } = fakeBackend([element({ testId: 'pay', frame: { x: 500, y: 300, w: 100, h: 40 }, across: pager })]);
    const swipe = jest.fn(async () => undefined);
    const handlers = createHandlers(noNavigation, { ...backend, swipe });
    await expect(dispatch(handlers, 'waitFor', { target: { testId: 'pay' }, scroll: true, timeoutMs: 400 })).rejects.toThrow(
      /on another page of a pager \(tabs or a carousel swiped sideways a page at a time\), and turning the pager 1 page towards it did not bring it.*press its tab, or drag across the pager itself \(app\.swipe: \{ from: "\d+,\d+", to: "\d+,\d+" \}\)/,
    );
    const calls = swipe.mock.calls as unknown as [{ x: number; y: number }, { x: number; y: number }][];
    // This page first, strictly vertically; then one drag across the pager, which did not turn, so no second.
    const sideways = calls.filter(([from, to]) => from.x !== to.x);
    expect(calls.findIndex(([from, to]) => from.x !== to.x)).toBe(calls.length - 1);
    expect(sideways.map(([from, to]) => [from, to])).toEqual([
      [
        { x: 332, y: 422 },
        { x: 59, y: 422 },
      ],
    ]);
  });

  // A carousel pager across the screen, its slides a page wide: `slide-N` sits on page N, beside the window until the
  // pager turns to it, and then only listed in what the pager holds outside the window, as a device lists it.
  const carousel = (slides: number) => {
    const frame = { x: 0, y: 200, w: 390, h: 300 };
    let page = 0;
    const swipes: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    const pressed: string[] = [];
    const { backend } = fakeBackend([]);
    const slide = (n: number) =>
      element({ i: n, testId: `slide-${n}`, frame: { x: (n - page) * 390 + 20, y: 250, w: 350, h: 200 }, across: { frame, pager: true } });
    const all = () => Array.from({ length: slides }, (_, n) => slide(n));
    const shown = (e: Element) => e.frame.x < 390 && e.frame.x + e.frame.w > 0;
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => ({ elements: all().filter(shown), aside: all().filter((e) => !shown(e)) }),
      swipe: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        swipes.push({ from, to });
        const dx = to.x - from.x;
        if (Math.abs(dx) > 100) page = Math.min(Math.max(page + (dx < 0 ? 1 : -1), 0), slides - 1);
      },
      press: async (e: Element) => {
        pressed.push(e.testId ?? '');
      },
    });
    return { handlers, swipes, pressed, page: () => page };
  };

  it('a press on a slide two pages over turns the pager to it, a page at a time, and presses it', async () => {
    const { handlers, swipes, pressed, page } = carousel(3);
    await dispatch(handlers, 'press', { testId: 'slide-2' });
    expect(pressed).toEqual(['slide-2']);
    expect(page()).toBe(2);
    const sideways = swipes.filter((s) => s.from.x !== s.to.x);
    expect(sideways.length).toBe(2);
    // Across the pager's own frame, towards the target.
    for (const s of sideways) {
      expect(s.from.y).toBe(350);
      expect(s.from.x).toBeGreaterThan(s.to.x);
    }
  });

  it('turns the pager back for a slide on an earlier page', async () => {
    const { handlers, pressed, page, swipes } = carousel(3);
    await dispatch(handlers, 'press', { testId: 'slide-2' });
    swipes.length = 0;
    await dispatch(handlers, 'press', { testId: 'slide-0' });
    expect(pressed).toEqual(['slide-2', 'slide-0']);
    expect(page()).toBe(0);
    for (const s of swipes.filter((s) => s.from.x !== s.to.x)) expect(s.from.x).toBeLessThan(s.to.x);
  });

  it('presses a slide on the page shown without turning anything', async () => {
    const { handlers, pressed, swipes } = carousel(3);
    await dispatch(handlers, 'press', { testId: 'slide-0' });
    expect(pressed).toEqual(['slide-0']);
    expect(swipes).toEqual([]);
  });

  it('swipes a carousel sideways along its own row, and starts a vertical scroll off it', async () => {
    const carousel = { frame: { x: 0, y: 400, w: 390, h: 200 }, pager: false };
    const swipes: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    let moved = false;
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      snapshot: () => ({
        elements: [element({ testId: 'card-9', frame: { x: moved ? 100 : 700, y: 450, w: 150, h: 100 }, across: carousel })],
      }),
      swipe: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        swipes.push({ from, to });
        moved = true;
      },
    });
    await dispatch(handlers, 'waitFor', { target: { testId: 'card-9' }, scroll: true, timeoutMs: 3000 });
    expect(swipes[0]!.from.y).toBe(500);
    expect(swipes[0]!.from.x).toBeGreaterThan(swipes[0]!.to.x);

    // Looking for something further down: the drag starts below the carousel, not on it.
    const down: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    const page = createHandlers(noNavigation, {
      ...backend,
      snapshot: () => ({ elements: [element({ testId: 'card-1', frame: { x: 20, y: 450, w: 150, h: 100 }, across: carousel })] }),
      swipe: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        down.push({ from, to });
      },
    });
    await expect(dispatch(page, 'waitFor', { target: { testId: 'footer' }, scroll: true, timeoutMs: 200 })).rejects.toThrow(/Timed out/);
    expect(down[0]!.from.y).toBeGreaterThan(600);
    expect(down[0]!.from.x).toBe(down[0]!.to.x);
  });
});

describe('a press right after a swipe', () => {
  it('on a device, waits for the scroll to stop coasting, not only to slow', async () => {
    let y = 300;
    const pressedAt: number[] = [];
    const { backend } = fakeBackend([]);
    const handlers = createHandlers(noNavigation, {
      ...backend,
      native: true,
      snapshot: () => ({ elements: [element({ testId: 'row', frame: { x: 0, y, w: 300, h: 40 } })] }),
      press: async (e: Element) => {
        pressedAt.push(e.frame.y);
      },
    });
    await dispatch(handlers, 'swipe', { direction: 'up' });
    // Decelerating: big moves, then under a point per look, then still.
    const steps = [40, 20, 8, 3, 0.8, 0.6, 0.5];
    const coast = setInterval(() => {
      y -= steps.shift() ?? 0;
    }, 40);
    await dispatch(handlers, 'press', { testId: 'row' });
    clearInterval(coast);
    expect(steps.length).toBe(0);
    expect(pressedAt).toEqual([y]);
  });
});

describe('typing on what is no text field', () => {
  it('refuses a keypad drawn as buttons: nothing takes the keys, and it says to press them', async () => {
    const typed: string[] = [];
    const { backend } = fakeBackend([element({ i: 0, kind: 'view', testId: 'pin-keypad' }), element({ i: 1, testId: 'numpad-1-button', parent: 0 })]);
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'type', { text: '1111', target: { testId: 'pin-keypad' } })).rejects.toThrow(
      /is no text field \(a view, with none inside it\).*press each key/,
    );
    expect(typed).toEqual([]);
  });

  it('types through a wrapper that holds its field, or a press that focused a field elsewhere', async () => {
    const typed: string[] = [];
    const field = element({ i: 1, kind: 'input', testId: 'code-input', parent: 0 });
    const { backend } = fakeBackend([element({ i: 0, kind: 'view', testId: 'code' }), field]);
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: '42', target: { testId: 'code' } });
    expect(typed.join('')).toBe('42');
  });
});

describe('typing with no field holding the focus', () => {
  it('fails when no target is named and the keys change nothing on screen', async () => {
    const field = element({ i: 0, kind: 'input', testId: 'code', value: '654321' });
    const { backend } = fakeBackend([field]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'type', { text: '123456', clear: true })).rejects.toThrow(/nothing was typed: no field had the focus/);
  });

  it('fails for a field drawn under another view that never took the keys', async () => {
    const field = element({ i: 0, kind: 'input', testId: 'code', value: '654321', hidden: 'inert' });
    const { backend } = fakeBackend([field]);
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'type', { text: '123456', target: { testId: 'code' } })).rejects.toThrow(
      /nothing was typed.*\{"testId":"code"\} is a field drawn under another view/,
    );
  });

  it('passes when the keys reach a field anyway (a host that types into the element it is given)', async () => {
    const field = element({ i: 0, kind: 'input', testId: 'code', value: '', hidden: 'inert' });
    const { backend } = fakeBackend([field]);
    backend.typeText = async (text) => {
      field.value = `${field.value ?? ''}${text}`;
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: '42', target: { testId: 'code' } });
    expect(field.value).toBe('42');
  });

  it('types into the field that holds the focus without a target', async () => {
    const field = element({ i: 0, kind: 'input', testId: 'code', focused: true });
    const typed: string[] = [];
    const { backend } = fakeBackend([field]);
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: '42' });
    expect(typed.join('')).toBe('42');
  });
});

describe('typing on a screen that is still changing', () => {
  it('stops when the focus moves to another field halfway, and says what went where', async () => {
    const fields = [element({ i: 0, kind: 'input', testId: 'email', focused: true }), element({ i: 1, kind: 'input', testId: 'code' })];
    const { backend } = fakeBackend(fields);
    const typed: string[] = [];
    backend.typeText = async (text) => {
      typed.push(text);
      if (typed.length === 3) [fields[0]!.focused, fields[1]!.focused] = [false, true];
    };
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'type', { text: '123456' })).rejects.toThrow(
      /the focus moved from #email to #code while typing: "123" went to the first and the rest was not typed.*target: "#code"/,
    );
    expect(typed.join('')).toBe('123');
  });

  it('presses the control around a field that takes no touch, on a device, and types once it has the focus', async () => {
    const button = element({ i: 0, frame: { x: 0, y: 100, w: 300, h: 80 } });
    const field = element({ i: 1, kind: 'input', testId: 'code', value: '000000', hidden: 'inert', parent: 0, frame: { x: 0, y: 100, w: 300, h: 80 } });
    const backend: Backend = { ...fakeBackend([button, field]).backend, native: true };
    const pressed: unknown[] = [];
    const focus = async (...at: unknown[]) => {
      pressed.push(at);
      field.focused = true;
    };
    backend.press = focus as never;
    backend.pressPoint = focus as never;
    backend.deleteBackward = async () => {
      field.value = '';
    };
    backend.typeText = async (text) => {
      if (field.focused) field.value = `${field.value ?? ''}${text}`;
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: '123456', target: { testId: 'code' }, clear: true });
    expect(pressed).toHaveLength(1);
    expect(field.value).toBe('123456');
  });
});

describe('typing into a field another one keeps the focus from', () => {
  const account = () => element({ i: 1, kind: 'input', testId: 'account', focused: true });
  const name = () => element({ i: 2, kind: 'input', testId: 'name', frame: { x: 0, y: 700, w: 300, h: 40 }, covered: true });

  it('closes the keyboard over a covered field before tapping it, and types once it has the focus', async () => {
    const a = account();
    const n = name();
    const typed: string[] = [];
    const { backend } = fakeBackend([a, n]);
    backend.dismissKeyboard = async () => {
      n.covered = undefined;
    };
    backend.press = async (e) => {
      if (e.testId === 'name' && !n.covered) {
        a.focused = undefined;
        n.focused = true;
      }
    };
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: 'Ana', target: { testId: 'name' } });
    expect(n.focused).toBe(true);
    expect(typed.join('')).toBe('Ana');
  });

  it('refuses to type when the field never takes the focus, naming the one that has it', async () => {
    const typed: string[] = [];
    const n = name();
    const { backend } = fakeBackend([account(), n]);
    backend.dismissKeyboard = async () => {
      n.covered = undefined;
    };
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await expect(dispatch(handlers, 'type', { text: 'Ana', target: { testId: 'name' } })).rejects.toThrow(/did not take the focus: #account still has it/);
    expect(typed).toEqual([]);
  });

  it('leaves a testID on a wrapper alone: its field holds the focus, not the wrapper', async () => {
    const typed: string[] = [];
    const wrapper = element({ i: 3, kind: 'view', testId: 'wrapper' });
    const inner = element({ i: 4, kind: 'input', focused: true, parent: 3 });
    const { backend } = fakeBackend([wrapper, inner]);
    backend.typeText = async (text) => {
      typed.push(text);
    };
    const handlers = createHandlers(noNavigation, backend);
    await dispatch(handlers, 'type', { text: 'x', target: { testId: 'wrapper' } });
    expect(typed).toEqual(['x']);
  });
});

describe('going back with something open over the screen', () => {
  const backdrop = element({ i: 5, testId: 'backdrop', parent: 4, frame: { x: 0, y: 0, w: 390, h: 844 } });
  const content = element({ i: 6, testId: 'confirm', parent: 4, frame: { x: 0, y: 600, w: 390, h: 60 } });
  const layer = element({ i: 4, kind: 'view', frame: { x: 0, y: 0, w: 390, h: 844 } });
  const back = async (elements: Element[], closes: boolean) => {
    let open = true;
    const presses: string[] = [];
    const drags: { x: number; y: number }[][] = [];
    const goBack = jest.fn();
    const { backend } = fakeBackend([]);
    const handlers = createHandlers({ ...noNavigation, canGoBack: () => true, goBack } as never, {
      ...backend,
      snapshot: () => (open ? { elements, presenting: { i: 4, modal: false } } : { elements: [] }),
      press: async (e) => {
        presses.push(e.testId ?? '');
        if (closes) open = false;
      },
      swipe: async (from, to) => {
        drags.push([from, to]);
        if (closes) open = false;
      },
    });
    const result = await dispatch(handlers, 'back', {});
    return { result, presses, drags, wentBack: goBack.mock.calls.length };
  };

  it('closes the sheet and leaves the screen under it where it is', async () => {
    const { result, presses, wentBack } = await back([layer, backdrop, content], true);
    expect(presses).toEqual(['backdrop']);
    expect(wentBack).toBe(0);
    expect(result).toMatchObject({ closed: 'sheet' });
  });

  it('waits for a sheet still sliding in, which ignores the tap that would close it', async () => {
    let looks = 0;
    let open = true;
    const goBack = jest.fn();
    const { backend } = fakeBackend([]);
    const handlers = createHandlers({ ...noNavigation, canGoBack: () => true, goBack } as never, {
      ...backend,
      snapshot: () => {
        looks++;
        const y = Math.max(400, 800 - looks * 100);
        return open ? { elements: [layer, backdrop, { ...content, frame: { ...content.frame, y } }], presenting: { i: 4, modal: false } } : { elements: [] };
      },
      press: async () => {
        if (looks > 4) open = false;
      },
    });
    expect(await dispatch(handlers, 'back', {})).toMatchObject({ closed: 'sheet' });
    expect(goBack).not.toHaveBeenCalled();
  });

  it('closes a tall sheet by the strip it leaves above its card', async () => {
    const strip = { ...backdrop, frame: { x: 0, y: 0, w: 390, h: 180 } };
    const { presses, wentBack } = await back([layer, strip, { ...content, frame: { x: 0, y: 170, w: 390, h: 600 } }], true);
    expect(presses).toEqual(['backdrop']);
    expect(wentBack).toBe(0);
  });

  it('drags a sheet that covers the whole window down by its handle', async () => {
    const handle = element({ i: 5, kind: 'view', testId: 'grabber', parent: 4, frame: { x: 177, y: 62, w: 36, h: 4 } });
    const { result, drags, wentBack } = await back([layer, handle, { ...content, frame: { x: 0, y: 80, w: 390, h: 700 } }], true);
    expect(drags).toHaveLength(1);
    expect(drags[0]![0]).toEqual({ x: 195, y: 64 });
    expect(drags[0]![1]!.y).toBeGreaterThan(700);
    expect(wentBack).toBe(0);
    expect(result).toMatchObject({ closed: 'sheet' });
  });

  it('drags no small view that is not at the top of the sheet, or that says something', async () => {
    const line = element({ i: 5, kind: 'view', parent: 4, frame: { x: 177, y: 400, w: 36, h: 4 } });
    const card = { ...content, frame: { x: 0, y: 80, w: 390, h: 700 } };
    expect((await back([layer, line, card], true)).drags).toEqual([]);
    expect((await back([layer, { ...line, text: 'New', frame: { x: 177, y: 62, w: 36, h: 4 } }, card], true)).drags).toEqual([]);
  });

  it('presses no wide control that says something, or that stands beside other content', async () => {
    const strip = { ...backdrop, frame: { x: 0, y: 0, w: 390, h: 180 } };
    expect((await back([layer, { ...strip, text: 'Delete account' }, { ...content, frame: { x: 0, y: 190, w: 390, h: 60 } }], true)).presses).toEqual([]);
    expect((await back([layer, strip, { ...content, frame: { x: 0, y: 20, w: 390, h: 60 } }], true)).presses).toEqual([]);
  });

  it('goes back when a tap beside the sheet does not close it', async () => {
    const { presses, wentBack } = await back([layer, backdrop, content], false);
    expect(presses).toEqual(['backdrop']);
    expect(wentBack).toBe(1);
  });

  it('presses no large control that wraps the content: it is not what closes the sheet', async () => {
    const { presses, wentBack } = await back([layer, backdrop, { ...content, parent: 5 }], true);
    expect(presses).toEqual([]);
    expect(wentBack).toBe(1);
  });
});
