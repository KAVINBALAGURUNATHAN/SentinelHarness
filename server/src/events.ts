import { EventEmitter } from 'node:events';

/**
 * Single in-process bus. The HTTP layer subscribes and forwards everything to
 * the dashboard over SSE, so the UI sees detection -> isolation -> healing as
 * it happens rather than after the run finishes.
 */
export interface HarnessEvent {
  type:
    | 'run:started'
    | 'run:updated'
    | 'run:finished'
    | 'attempt:started'
    | 'attempt:finished'
    | 'tool:called'
    | 'finding'
    | 'intervention';
  runId: string;
  ts: number;
  payload: unknown;
}

class HarnessBus extends EventEmitter {
  emitEvent(e: Omit<HarnessEvent, 'ts'>) {
    const full: HarnessEvent = { ...e, ts: Date.now() };
    this.emit('event', full);
    return full;
  }
}

export const bus = new HarnessBus();
bus.setMaxListeners(100);
