import type { StreamEventDto, StreamEventType } from '@juice-clone/sdk';

export type StreamListener = (event: StreamEventDto) => void;

export class StreamEventBus {
  private listeners = new Set<StreamListener>();
  private seq = 0;

  nextId(): string {
    this.seq += 1;
    return `${Date.now()}-${this.seq}`;
  }

  emit<T>(event: StreamEventType, data: T): StreamEventDto<T> {
    const payload: StreamEventDto<T> = {
      id: this.nextId(),
      event,
      data,
    };
    for (const listener of this.listeners) {
      try {
        listener(payload);
      } catch {
        // Ignore individual listener errors
      }
    }
    return payload;
  }

  subscribe(listener: StreamListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  clear(): void {
    this.listeners.clear();
  }
}
