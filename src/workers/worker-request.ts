import type { CedarWorkerRequest, CedarWorkerResponse } from './cedar.protocol.js';

export interface PendingWorkerRequest {
  responseType: CedarWorkerResponse['type'];
  onResponse: (message: CedarWorkerResponse) => void;
  onFailOpen: () => void;
}

export interface SendWorkerRequestOptions<Response extends CedarWorkerResponse, Result> {
  pending: Map<number, PendingWorkerRequest>;
  worker: Worker;
  id: number;
  responseType: Response['type'];
  timeoutMs: number;
  createMessage: (id: number) => CedarWorkerRequest;
  select: (response: Response) => Result;
  fallback: Result;
  /** Called when the timeout fires, before the request settles with its fallback. */
  onTimeout?: () => void;
  /**
   * Called before settling with the fallback when the request could not be
   * delivered (`postMessage` threw) or its response could not be read (`select`
   * threw). Normal fail-open settlement still happens; the service uses this to
   * surface transport failures to fail-closed callers.
   */
  onTransportFailure?: (error: unknown) => void;
}

/**
 * Posts one worker request and settles it on response, fail-open, timeout, or
 * postMessage failure. Timers are cleared on every settlement and late
 * responses for a timed-out id are ignored because the pending entry is gone.
 */
export function sendWorkerRequest<Response extends CedarWorkerResponse, Result>(
  options: SendWorkerRequestOptions<Response, Result>,
): Promise<Result> {
  const { pending, worker, id, responseType, timeoutMs, createMessage, select, fallback } = options;
  return new Promise<Result>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const notifyTransportFailure = (error: unknown) => {
      try {
        options.onTransportFailure?.(error);
      } catch (callbackError) {
        console.error(
          '[cedar-monaco-editor] Failed to handle worker transport failure:',
          callbackError,
        );
      }
    };
    const settle = (value: Result) => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      resolve(value);
    };
    pending.set(id, {
      responseType,
      onResponse: (message) => {
        try {
          settle(select(message as Response));
        } catch (error) {
          console.error('[cedar-monaco-editor] Failed to read worker response:', error);
          notifyTransportFailure(error);
          settle(fallback);
        }
      },
      onFailOpen: () => settle(fallback),
    });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        console.warn(
          `[cedar-monaco-editor] Worker request '${responseType}' timed out after ${timeoutMs}ms; failing open.`,
        );
        try {
          options.onTimeout?.();
        } catch (error) {
          console.error('[cedar-monaco-editor] Failed to handle worker request timeout:', error);
        } finally {
          settle(fallback);
        }
      }, timeoutMs);
    }

    try {
      worker.postMessage(createMessage(id));
    } catch (error) {
      pending.delete(id);
      console.error('[cedar-monaco-editor] Failed to post worker request:', error);
      notifyTransportFailure(error);
      settle(fallback);
    }
  });
}
