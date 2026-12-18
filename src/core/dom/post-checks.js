// Runs one feature's check on each post when it appears and a few times after, because
// Facebook fills a post's header in after drawing the post. check(element) returns true once
// it's done with that post (hidden, or nothing left to wait for), which stops the retries.

const RETRIES = [300, 1200, 3000];

export function watchPostChecks({ posts, enabled, check, onRemove, onUpdate, retries = RETRIES, schedule = setTimeout, cancel = clearTimeout }) {
  const timers = new Map();
  const done = new WeakSet();
  let stops = null;

  function forget(element) {
    for (const timer of timers.get(element) ?? []) cancel(timer);
    timers.delete(element);
    done.delete(element);
  }

  function run(element) {
    if (!enabled() || done.has(element) || !element.isConnected) return;
    if (!check(element)) return;
    done.add(element);
    for (const timer of timers.get(element) ?? []) cancel(timer);
    timers.delete(element);
  }

  function track({ element }) {
    forget(element);
    if (!enabled()) return;
    run(element);
    if (done.has(element) || !element.isConnected) return;
    timers.set(element, retries.map((delay) => schedule(() => {
      timers.get(element)?.shift();
      run(element);
    }, delay)));
  }

  function attach() {
    if (stops) return new Set();
    let replayed = new Set();
    stops = [
      posts.on('post/add', (post) => {
        replayed?.add(post.element);
        track(post);
      }),
      posts.on('post/update', (post) => {
        run(post.element);
        onUpdate?.(post);
      }),
      posts.on('post/remove', (post) => {
        forget(post.element);
        onRemove?.(post);
      }),
    ];
    const seen = replayed;
    replayed = null;
    return seen;
  }

  function detach() {
    if (stops) {
      for (const stop of stops) stop();
      stops = null;
    }
    for (const element of [...timers.keys()]) forget(element);
  }

  if (enabled()) attach();

  return {
    // A fresh look at every post after the switch comes back on, or detach when turned off.
    recheckAll() {
      if (!enabled()) {
        detach();
        return;
      }
      const replayed = !stops ? attach() : null;
      for (const post of posts.current()) {
        if (!replayed?.has(post.element)) track(post);
      }
    },
    stop() {
      detach();
    },
  };
}
