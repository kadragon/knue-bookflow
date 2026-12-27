// Simulate a server that sends headers but never finishes the JSON body.
export function stalledResponse(init?: RequestInit) {
  return new Response(
    new ReadableStream({
      start(controller) {
        const signal = init?.signal;
        if (signal?.aborted) return controller.error(signal.reason);
        signal?.addEventListener('abort', () =>
          controller.error(signal.reason),
        );
      },
    }),
  );
}
