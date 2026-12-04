import { Debouncer } from './Debouncer';

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('Debouncer', () => {
  afterEach(() => {
    rs.useRealTimers();
  });

  it('never runs runNow and a subsequent debounce concurrently and completes both in order', async () => {
    rs.useFakeTimers();
    const debouncer = new Debouncer(50);

    let active = 0;
    let maxConcurrent = 0;
    const order: string[] = [];
    const first = deferred();
    const second = deferred();

    debouncer.runNow(async () => {
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      order.push('first:start');
      await first.promise;
      order.push('first:end');
      active--;
    });

    // An fs-change arrives immediately while cold boot compile is still running.
    debouncer.debounce(async () => {
      active++;
      maxConcurrent = Math.max(maxConcurrent, active);
      order.push('second:start');
      await second.promise;
      order.push('second:end');
      active--;
    });

    expect(debouncer.isRunning).toBe(true);
    expect(order).toEqual(['first:start']);

    // Debounce timer fires while the first compile is still running — must NOT start concurrently.
    rs.advanceTimersByTime(100);
    await Promise.resolve();
    expect(order).toEqual(['first:start']);
    expect(maxConcurrent).toBe(1);

    // Finish the first compile — queued second compile now starts.
    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
    expect(maxConcurrent).toBe(1);

    second.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
    expect(maxConcurrent).toBe(1);
    expect(debouncer.isRunning).toBe(false);
  });

  it('coalesces multiple debounce calls arriving while runNow is in flight into one follow-up run', async () => {
    rs.useFakeTimers();
    const debouncer = new Debouncer(50);

    const ran: string[] = [];
    const first = deferred();

    debouncer.runNow(async () => {
      ran.push('boot');
      await first.promise;
    });

    debouncer.debounce(() => {
      ran.push('edit-1');
    });
    rs.advanceTimersByTime(50); // expires while running -> queued as pending
    debouncer.debounce(() => {
      ran.push('edit-2');
    });
    rs.advanceTimersByTime(50); // supersedes edit-1

    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(ran).toEqual(['boot', 'edit-2']);
    expect(debouncer.isRunning).toBe(false);
  });

  it('recovers from an error in the running callback and still executes the queued callback', async () => {
    rs.useFakeTimers();
    const debouncer = new Debouncer(20);
    const ran: string[] = [];
    const first = deferred();

    debouncer.runNow(async () => {
      ran.push('first');
      await first.promise;
      throw new Error('boom');
    });

    debouncer.debounce(() => {
      ran.push('second');
    });
    rs.advanceTimersByTime(20);

    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(ran).toEqual(['first', 'second']);
    expect(debouncer.isRunning).toBe(false);
  });
});
