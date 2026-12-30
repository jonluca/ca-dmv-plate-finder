// Merge asynchronous producers into one ordered stream. Closing wakes a pending
// read and lets the consumer drain already published events before it exits.
export function eventQueue<T>() {
  const items: T[] = [];
  let wake: (() => void) | undefined;
  let closed = false;

  function close() {
    closed = true;
    wake?.();
  }

  return {
    close,
    push(item: T) {
      if (closed) return;
      items.push(item);
      wake?.();
      wake = undefined;
    },
    async *[Symbol.asyncIterator]() {
      try {
        while (!closed || items.length) {
          if (items.length) yield items.shift()!;
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      } finally {
        close();
      }
    },
  };
}
