# The app gives up too early on FastSim, or a toast is gone

FastSim skips the time an app spends on its own timers, so no case waits out animations or idle screens. It keeps to real time while the app waits on a real backend: while a request is out and, with a kit that lists `backend-deadlines` in `share/capabilities`, while a timer of 1 to 20 s the app armed on the answer to a write (POST, PUT, PATCH, DELETE), or to the status polls after it, is pending.

- The app says "timed out" before the backend finished: an older kit skips that deadline. Install the current one (`fastsim_install`). A longer `timeoutMs` changes only the step's wait, not the app's deadline.
- Still skipped, by design: a wait the app starts after a GET alone, one shorter than 1 s or longer than 20 s, a repeating timer, and one it computes as what is left until a moment. Then make the backend finish first (a fixture), or mock the request.
- A backend slower than the app's own deadline fails on a phone too: a job worker just started takes its first job slowly, so run one case before measuring.
- A toast or a message that leaves on its own: check it in the step right after the press, with nothing in between.
- What time the app believes it is: the `launch-facts` section of `determinism`.
