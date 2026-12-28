import { setTimeout as delay } from 'node:timers/promises';

// A broken scheduler can leave every decoder slot occupied. Bound mock
// operations independently of fake browser clocks. A stalled fixture is
// an error, never a successful mutation assertion.
export function settleFixture(request) {
  let done = false;
  const guard = async () => {
    for (let turn = 0; turn < 100; turn++) {
      await delay(1);
      if (done) return;
    }
    throw new Error('Mock media operation did not settle');
  };
  return Promise.race([request, guard()]).finally(() => { done = true; });
}
